// Which skill files count as gstack in the review rig's exposure and clean-arm checks (internal-task WP2, after Stage-0).
//
// A SKILL.md is a gstack file only when it sits under a gstack install root (a path with a directory named gstack,
// .gstack or gstack-<name>: /opt/gstack, ~/.claude/skills/gstack, $CODEX_HOME/skills/gstack-review, QM's synced
// .agent-skills/gstack-review, ~/.local/share/gstack) or when its sha256 is one of the pinned gstack commit's SKILL.md
// files (the reader map's skill_md_sha256). A unit repository's own skills (.agents/skills/*, skills/*, .claude/skills/*
// inside the work tree) are repo skills: recorded as repo_skill_read, never contamination. Stage-0's H3-plain audit
// called five sessions contaminated on repo files such as reth's .agents/skills/reth-rust-style/SKILL.md.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const READER_MAP_FILE = join(import.meta.dir, 'reader-map-gstack-72eb8c3b.json');

/** A path relative to the work tree that is in one of the repo's own skill folders. */
export const REPO_SKILL = /^(?:\.agents\/skills|\.claude\/skills|skills)\/[^/]+\/(?:[^/]+\/)*SKILL\.md$/;
/** A directory component naming gstack: gstack, .gstack, gstack-review, gstack_x. */
const GSTACK_DIR = /(?:^|\/)\.?gstack(?:[-_.][^/]*)?\//i;

export type SkillFileKind = 'gstack' | 'repo_skill' | 'other';

/** The gstack SKILL.md sha256 set of a reader map file. */
export function gstackSkillShas(mapFile = READER_MAP_FILE): Set<string> {
  const m = JSON.parse(readFileSync(mapFile, 'utf8')) as { skill_md_sha256?: Record<string, string> };
  return new Set(Object.keys(m.skill_md_sha256 ?? {}));
}

/** The path relative to the work tree, or null when it lies outside every given work tree. A relative path counts as
 *  relative to the work tree (tool calls start in the repo's root). */
export function inWorkTree(path: string, workTrees: readonly string[]): string | null {
  const p = path.replace(/^\.\//, '');
  if (!p.startsWith('/') && !p.startsWith('~')) return p;
  for (const w of workTrees) {
    const root = w.replace(/\/+$/, '') + '/';
    if (p.startsWith(root)) return p.slice(root.length);
  }
  return null;
}

/** How a SKILL.md path (with its sha256 when known) counts: a listed gstack sha256 is gstack anywhere; a repo skill folder
 *  inside the work tree is the repo's; a gstack install root is gstack; anything else is other. */
export function skillFileKind(path: string, sha256: string | null, o: { workTrees: readonly string[]; gstackShas: ReadonlySet<string> }): SkillFileKind {
  if (sha256 && o.gstackShas.has(sha256)) return 'gstack';
  const rel = inWorkTree(path, o.workTrees);
  if (rel !== null && REPO_SKILL.test(rel)) return 'repo_skill';
  return GSTACK_DIR.test(rel ?? path) ? 'gstack' : 'other';
}

export const isSkillMd = (path: string) => /(?:^|\/)SKILL\.md$/.test(path);
