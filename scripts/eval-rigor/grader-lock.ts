#!/usr/bin/env bun
/**
 * Immutable grader/harness SHA-256 lock for autonomous R149 #5 hill-climbing loops (R152).
 *
 * Strictly scoped to autonomous hill-climbing loops where an agent edits prompts or retrieval code
 * unsupervised and the outer controller must prove grader, verifier, and harness files stayed byte-identical
 * across every optimization step. Never blocks ordinary development pull requests.
 *
 * Commands:
 *   bun scripts/eval-rigor/grader-lock.ts lock --files <glob|path...> --out <lock.json>
 *       [--root <dir>] [--label <name>] [--json]
 *   bun scripts/eval-rigor/grader-lock.ts verify --lock <lock.json>
 *       [--root <dir>] [--json]
 *
 * Security guarantees (fail closed):
 *   - Exact SHA-256 over raw file bytes, deterministic POSIX-normalized sorted manifest, plus manifest_sha256.
 *   - Re-expands locked glob/directory patterns on verify to detect newly added files as well as modified or missing files.
 *   - Walks every ancestor segment with lstatSync + realpathSync and refuses any symlink escaping --root
 *     (file symlink, intermediate directory symlink, or broken/cyclic symlink) as well as path traversal (..).
 *
 * Exit codes:
 *   0  lock written cleanly, or verify passed with zero drift/escapes
 *   1  verify detected modification, missing file, added file, symlink escape, non-regular file, or manifest tampering
 *   2  invalid CLI arguments, unmatched pattern on lock, unsafe path on lock, or unreadable/malformed lockfile
 */

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';

export const GRADER_LOCK_SCHEMA = 'grader-lock/1' as const;
export const GRADER_LOCK_VERIFY_SCHEMA = 'grader-lock-verify/1' as const;
export const GRADER_LOCK_SCOPE = 'r149-hill-climbing' as const;

const SHA256_RE = /^[0-9a-f]{64}$/;
const GLOB_META_RE = /[*?\[{]/;
const MAX_WALK_DEPTH = 64;

export const LockedFileEntrySchema = z.object({
  path: z.string().min(1),
  sha256: z.string().regex(SHA256_RE),
  bytes: z.number().int().nonnegative(),
  executable: z.boolean(),
  exec_mode: z.number().int().min(0).max(0o111),
  canonical_path: z.string().min(1),
  symlink_target: z.string().nullable(),
});
export type LockedFileEntry = z.infer<typeof LockedFileEntrySchema>;

export const GraderLockManifestSchema = z.object({
  schema: z.literal(GRADER_LOCK_SCHEMA),
  scope: z.literal(GRADER_LOCK_SCOPE),
  created_at: z.string(),
  label: z.string().optional(),
  patterns: z.array(z.string().min(1)).min(1),
  manifest_sha256: z.string().regex(SHA256_RE),
  files: z.array(LockedFileEntrySchema).min(1),
});
export type GraderLockManifest = z.infer<typeof GraderLockManifestSchema>;

export const ModifiedEntrySchema = z.object({
  path: z.string(),
  expected_sha256: z.string(),
  actual_sha256: z.string(),
  expected_bytes: z.number().int().nonnegative(),
  actual_bytes: z.number().int().nonnegative(),
});

export const MissingEntrySchema = z.object({
  path: z.string(),
  expected_sha256: z.string(),
});

export const AddedEntrySchema = z.object({
  path: z.string(),
  actual_sha256: z.string(),
  actual_bytes: z.number().int().nonnegative(),
});

export const ModeChangedEntrySchema = z.object({
  path: z.string(),
  expected_executable: z.boolean(),
  actual_executable: z.boolean(),
  expected_exec_mode: z.number().int().min(0).max(0o111),
  actual_exec_mode: z.number().int().min(0).max(0o111),
});

export const PathViolationSchema = z.object({
  path: z.string(),
  detail: z.string(),
});

export const GraderLockVerifyReportSchema = z.object({
  schema: z.literal(GRADER_LOCK_VERIFY_SCHEMA),
  scope: z.literal(GRADER_LOCK_SCOPE),
  verdict: z.enum(['pass', 'fail']),
  checked_at: z.string(),
  lock_path: z.string().nullable(),
  root: z.string(),
  locked_files: z.number().int().nonnegative(),
  verified_files: z.number().int().nonnegative(),
  manifest_tampered: z.boolean(),
  modified: z.array(ModifiedEntrySchema),
  mode_changed: z.array(ModeChangedEntrySchema),
  missing: z.array(MissingEntrySchema),
  added: z.array(AddedEntrySchema),
  symlink_escapes: z.array(PathViolationSchema),
  non_regular: z.array(PathViolationSchema),
});
export type GraderLockVerifyReport = z.infer<typeof GraderLockVerifyReportSchema>;

// ---- Path normalization & symlink safety ---------------------------------------------------------------------------

function comparePosix(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toPosix(p: string): string {
  return p.split(sep).join('/');
}

/** Normalize and validate a relative POSIX path or glob pattern (forbids absolute paths, NUL bytes, and ..). */
export function normalizeSafeRelativePattern(raw: string): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new Error('path/pattern must be a non-empty string');
  }
  if (raw.includes('\0')) {
    throw new Error('path/pattern must not contain NUL bytes');
  }
  const normalized = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!normalized || normalized === '.') {
    throw new Error(`refusing root-wide or empty pattern: ${JSON.stringify(raw)}`);
  }
  if (isAbsolute(raw) || normalized.startsWith('/')) {
    throw new Error(`path/pattern must be relative to root, received ${JSON.stringify(raw)}`);
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '') {
      throw new Error(`unsafe path/pattern segment in ${JSON.stringify(raw)}`);
    }
  }
  return normalized;
}

function isInsideRoot(rootReal: string, candidateReal: string): boolean {
  if (candidateReal === rootReal) return true;
  const prefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
  return candidateReal.startsWith(prefix);
}

function sha256File(absPath: string, st?: { mode: number }): { sha256: string; bytes: number; executable: boolean; exec_mode: number } {
  const fileStat = st ?? statSync(absPath);
  const execMode = fileStat.mode & 0o111;
  const buf = readFileSync(absPath);
  const sha256 = createHash('sha256').update(buf).digest('hex');
  return { sha256, bytes: buf.byteLength, executable: execMode !== 0, exec_mode: execMode };
}

interface ScannedFileMeta {
  sha256: string;
  bytes: number;
  executable: boolean;
  exec_mode: number;
  canonical_path: string;
  symlink_target: string | null;
}

type PathInspection =
  | { kind: 'file'; absPath: string; sha256: string; bytes: number; executable: boolean; exec_mode: number; canonical_path: string; symlink_target: string | null }
  | { kind: 'directory'; absPath: string }
  | { kind: 'missing' }
  | { kind: 'symlink_escape'; detail: string }
  | { kind: 'non_regular'; detail: string };

/**
 * Inspect a single relative POSIX path beneath rootReal, checking every ancestor component with lstatSync.
 * Any symlink whose resolved target escapes rootReal (or is broken/cyclic) returns kind="symlink_escape".
 */
function inspectPathUnderRoot(rootReal: string, relPosix: string): PathInspection {
  let clean: string;
  try {
    clean = normalizeSafeRelativePattern(relPosix);
  } catch (err) {
    return { kind: 'symlink_escape', detail: err instanceof Error ? err.message : String(err) };
  }

  const segments = clean.split('/');
  let cur = rootReal;
  let leafLstat: ReturnType<typeof lstatSync> | null = null;
  for (let i = 0; i < segments.length; i++) {
    cur = join(cur, segments[i]!);
    let lst;
    try {
      lst = lstatSync(cur);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return { kind: 'missing' };
      }
      throw err;
    }

    if (lst.isSymbolicLink()) {
      let targetReal: string;
      try {
        targetReal = realpathSync(cur);
      } catch (err) {
        return {
          kind: 'symlink_escape',
          detail: `broken or cyclic symlink at ${segments.slice(0, i + 1).join('/')}: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      if (!isInsideRoot(rootReal, targetReal)) {
        return {
          kind: 'symlink_escape',
          detail: `symlink at ${segments.slice(0, i + 1).join('/')} escapes root (${targetReal})`,
        };
      }
    }

    if (i === segments.length - 1) {
      leafLstat = lst;
    } else {
      let st;
      try {
        st = statSync(cur);
      } catch {
        return { kind: 'missing' };
      }
      if (!st.isDirectory()) {
        return { kind: 'missing' };
      }
    }
  }

  let finalStat;
  try {
    finalStat = statSync(cur);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { kind: 'missing' };
    return { kind: 'symlink_escape', detail: `cannot stat ${clean}: ${err instanceof Error ? err.message : String(err)}` };
  }

  // Final defense-in-depth realpath containment check.
  let finalReal: string;
  try {
    finalReal = realpathSync(cur);
  } catch (err) {
    return { kind: 'symlink_escape', detail: `cannot resolve realpath for ${clean}: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!isInsideRoot(rootReal, finalReal)) {
    return { kind: 'symlink_escape', detail: `resolved path escapes root (${finalReal})` };
  }

  if (finalStat.isDirectory()) {
    return { kind: 'directory', absPath: cur };
  }
  if (!finalStat.isFile()) {
    return { kind: 'non_regular', detail: `path ${clean} is not a regular file` };
  }
  const { sha256, bytes, executable, exec_mode } = sha256File(cur, finalStat);
  const canonicalPath = toPosix(relative(rootReal, finalReal));
  let symlinkTarget: string | null = null;
  if (leafLstat?.isSymbolicLink()) {
    try {
      symlinkTarget = readlinkSync(cur);
    } catch (err) {
      return { kind: 'symlink_escape', detail: `cannot readlink ${clean}: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  return {
    kind: 'file',
    absPath: cur,
    sha256,
    bytes,
    executable,
    exec_mode,
    canonical_path: canonicalPath,
    symlink_target: symlinkTarget,
  };
}

interface SubtreeScanResult {
  files: Map<string, ScannedFileMeta>;
  symlinkEscapes: Map<string, string>;
  nonRegular: Map<string, string>;
}

/**
 * Safely walk a directory subtree beneath rootReal without following symlinks outside rootReal,
 * recording every regular file (and its canonical path + symlink target) and every symlink escape encountered.
 * Detects cycles on the current ancestry stack (never suppressing independent logical aliases that match a glob).
 * Skips repo-root node_modules only when walking from root (relDir === '') unless explicitly requested;
 * nested node_modules inside subdirectories are always hashed.
 */
function walkSubtreeSafe(
  rootReal: string,
  relStart: string,
  opts: { includeGit?: boolean; includeRootNodeModules?: boolean; filterGlob?: Bun.Glob } = {},
): SubtreeScanResult {
  const files = new Map<string, ScannedFileMeta>();
  const symlinkEscapes = new Map<string, string>();
  const nonRegular = new Map<string, string>();

  const startAbs = relStart ? join(rootReal, ...relStart.split('/')) : rootReal;
  if (relStart) {
    const check = inspectPathUnderRoot(rootReal, relStart);
    if (check.kind === 'symlink_escape') {
      symlinkEscapes.set(relStart, check.detail);
      return { files, symlinkEscapes, nonRegular };
    }
    if (check.kind === 'non_regular') {
      nonRegular.set(relStart, check.detail);
      return { files, symlinkEscapes, nonRegular };
    }
    if (check.kind !== 'directory') {
      return { files, symlinkEscapes, nonRegular };
    }
  }

  const walk = (absDir: string, relDir: string, ancestors: ReadonlySet<string>, depth: number) => {
    if (depth > MAX_WALK_DEPTH) {
      symlinkEscapes.set(relDir || '.', `max directory traversal depth (${MAX_WALK_DEPTH}) exceeded`);
      return;
    }
    let dirReal: string;
    try {
      dirReal = realpathSync(absDir);
    } catch (err) {
      symlinkEscapes.set(relDir || '.', `broken directory symlink: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (!isInsideRoot(rootReal, dirReal)) {
      symlinkEscapes.set(relDir || '.', `directory symlink escapes root (${dirReal})`);
      return;
    }
    if (ancestors.has(dirReal)) return;
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(dirReal);

    const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) => comparePosix(a.name, b.name));
    for (const entry of entries) {
      const name = entry.name;
      if (name === '.git' && !opts.includeGit) continue;
      if (name === 'node_modules' && relDir === '' && !opts.includeRootNodeModules) continue;

      const childRel = relDir ? `${relDir}/${name}` : name;
      const childAbs = join(absDir, name);

      let lst;
      try {
        lst = lstatSync(childAbs);
      } catch {
        continue;
      }

      if (lst.isSymbolicLink()) {
        let targetReal: string;
        try {
          targetReal = realpathSync(childAbs);
        } catch (err) {
          if (!opts.filterGlob || opts.filterGlob.match(childRel)) {
            symlinkEscapes.set(childRel, `broken or cyclic symlink: ${err instanceof Error ? err.message : String(err)}`);
          }
          continue;
        }
        if (!isInsideRoot(rootReal, targetReal)) {
          let isDirTarget = false;
          try {
            isDirTarget = statSync(childAbs).isDirectory();
          } catch {
            isDirTarget = true;
          }
          if (!opts.filterGlob || isDirTarget || opts.filterGlob.match(childRel)) {
            symlinkEscapes.set(childRel, `symlink escapes root (${targetReal})`);
          }
          continue;
        }
        let targetStat;
        try {
          targetStat = statSync(childAbs);
        } catch (err) {
          symlinkEscapes.set(childRel, `symlink target disappeared mid-walk: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        if (targetStat.isDirectory()) {
          walk(childAbs, childRel, nextAncestors, depth + 1);
        } else if (targetStat.isFile()) {
          if (!opts.filterGlob || opts.filterGlob.match(childRel)) {
            let linkTarget: string;
            try {
              linkTarget = readlinkSync(childAbs);
            } catch (err) {
              symlinkEscapes.set(childRel, `cannot readlink ${childRel}: ${err instanceof Error ? err.message : String(err)}`);
              continue;
            }
            const meta = sha256File(childAbs, targetStat);
            files.set(childRel, {
              ...meta,
              canonical_path: toPosix(relative(rootReal, targetReal)),
              symlink_target: linkTarget,
            });
          }
        } else if (!opts.filterGlob || opts.filterGlob.match(childRel)) {
          nonRegular.set(childRel, `symlink points to non-regular file (${targetReal})`);
        }
        continue;
      }

      if (lst.isDirectory()) {
        walk(childAbs, childRel, nextAncestors, depth + 1);
      } else if (lst.isFile()) {
        if (!opts.filterGlob || opts.filterGlob.match(childRel)) {
          const meta = sha256File(childAbs, lst);
          const childReal = join(dirReal, name);
          files.set(childRel, {
            ...meta,
            canonical_path: toPosix(relative(rootReal, childReal)),
            symlink_target: null,
          });
        }
      } else if (!opts.filterGlob || opts.filterGlob.match(childRel)) {
        nonRegular.set(childRel, `non-regular file entry detected at ${childRel}`);
      }
    }
  };

  walk(startAbs, relStart, new Set<string>(), 0);
  return { files, symlinkEscapes, nonRegular };
}

function staticGlobPrefix(pattern: string): string {
  const segments = pattern.split('/');
  const prefix: string[] = [];
  for (const seg of segments) {
    if (GLOB_META_RE.test(seg)) break;
    prefix.push(seg);
  }
  return prefix.join('/');
}

function expandPatternSafe(rootReal: string, pattern: string): SubtreeScanResult {
  const files = new Map<string, ScannedFileMeta>();
  const symlinkEscapes = new Map<string, string>();
  const nonRegular = new Map<string, string>();
  const segments = pattern.split('/');
  const includeGit = segments.includes('.git');
  const includeRootNodeModules = segments[0] === 'node_modules';

  if (!GLOB_META_RE.test(pattern)) {
    const inspected = inspectPathUnderRoot(rootReal, pattern);
    if (inspected.kind === 'symlink_escape') {
      symlinkEscapes.set(pattern, inspected.detail);
      return { files, symlinkEscapes, nonRegular };
    }
    if (inspected.kind === 'non_regular') {
      nonRegular.set(pattern, inspected.detail);
      return { files, symlinkEscapes, nonRegular };
    }
    if (inspected.kind === 'file') {
      files.set(pattern, {
        sha256: inspected.sha256,
        bytes: inspected.bytes,
        executable: inspected.executable,
        exec_mode: inspected.exec_mode,
        canonical_path: inspected.canonical_path,
        symlink_target: inspected.symlink_target,
      });
      return { files, symlinkEscapes, nonRegular };
    }
    if (inspected.kind === 'directory') {
      return walkSubtreeSafe(rootReal, pattern, { includeGit, includeRootNodeModules: true });
    }
    return { files, symlinkEscapes, nonRegular };
  }

  const prefix = staticGlobPrefix(pattern);
  const matcher = new Bun.Glob(pattern);
  return walkSubtreeSafe(rootReal, prefix, {
    includeGit,
    includeRootNodeModules,
    filterGlob: matcher,
  });
}

// ---- Manifest hashing, lock, and verify ----------------------------------------------------------------------------

/** Deterministic SHA-256 over canonical lock payload ({ schema, scope, patterns, files }). */
export function computeManifestSha256(
  patterns: readonly string[],
  files: readonly LockedFileEntry[],
): string {
  const canonical = JSON.stringify({
    schema: GRADER_LOCK_SCHEMA,
    scope: GRADER_LOCK_SCOPE,
    patterns,
    files: files.map((f) => ({
      path: f.path,
      sha256: f.sha256,
      bytes: f.bytes,
      executable: f.executable,
      exec_mode: f.exec_mode,
      canonical_path: f.canonical_path,
      symlink_target: f.symlink_target,
    })),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export interface CreateGraderLockOptions {
  /** Relative file paths, directory paths, or globs beneath root. */
  files: readonly string[];
  /** Root directory containing the files (defaults to process.cwd()). */
  root?: string;
  /** Optional lockfile destination path to write JSON manifest to. */
  outPath?: string;
  /** Optional descriptive loop/run label. */
  label?: string;
}

/**
 * Create a deterministic SHA-256 lock manifest for grader/verifier/harness files before a hill-climbing loop starts.
 * Fails closed if any pattern escapes root, hits a symlink escape, or matches zero regular files.
 */
export function createGraderLock(opts: CreateGraderLockOptions): GraderLockManifest {
  if (!opts.files.length) {
    throw new Error('at least one file, directory, or glob must be provided via --files');
  }
  const rootAbs = resolve(opts.root ?? process.cwd());
  if (!existsSync(rootAbs)) {
    throw new Error(`root directory not found: ${rootAbs}`);
  }
  const rootReal = realpathSync(rootAbs);

  const normalizedPatterns = [...new Set(opts.files.map((p) => normalizeSafeRelativePattern(p)))].sort(comparePosix);
  const collected = new Map<string, ScannedFileMeta>();

  for (const pattern of normalizedPatterns) {
    const res = expandPatternSafe(rootReal, pattern);
    if (res.symlinkEscapes.size > 0) {
      const details = [...res.symlinkEscapes.entries()]
        .sort(([a], [b]) => comparePosix(a, b))
        .map(([p, d]) => `${p}: ${d}`)
        .join('; ');
      throw new Error(`refusing to lock unsafe/escaping symlink(s) under ${pattern}: ${details}`);
    }
    if (res.nonRegular.size > 0) {
      const details = [...res.nonRegular.entries()]
        .sort(([a], [b]) => comparePosix(a, b))
        .map(([p, d]) => `${p}: ${d}`)
        .join('; ');
      throw new Error(`refusing to lock non-regular file(s) under ${pattern}: ${details}`);
    }
    if (res.files.size === 0) {
      throw new Error(`pattern matched zero regular files under ${rootReal}: ${pattern}`);
    }
    for (const [relPath, meta] of res.files.entries()) {
      collected.set(relPath, meta);
    }
  }

  const entries: LockedFileEntry[] = [...collected.entries()]
    .sort(([a], [b]) => comparePosix(a, b))
    .map(([path, meta]) => ({
      path,
      sha256: meta.sha256,
      bytes: meta.bytes,
      executable: meta.executable,
      exec_mode: meta.exec_mode,
      canonical_path: meta.canonical_path,
      symlink_target: meta.symlink_target,
    }));

  const manifestSha = computeManifestSha256(normalizedPatterns, entries);
  const manifest = GraderLockManifestSchema.parse({
    schema: GRADER_LOCK_SCHEMA,
    scope: GRADER_LOCK_SCOPE,
    created_at: new Date().toISOString(),
    ...(opts.label ? { label: opts.label } : {}),
    patterns: normalizedPatterns,
    manifest_sha256: manifestSha,
    files: entries,
  });

  if (opts.outPath) {
    const absOut = resolve(opts.outPath);
    const outExists = existsSync(absOut);
    const outReal = outExists ? realpathSync(absOut) : null;
    const outStat = outExists ? statSync(absOut) : null;
    for (const entry of entries) {
      const lockedAbs = join(rootReal, ...entry.path.split('/'));
      if (absOut === lockedAbs) {
        throw new Error(`refusing to overwrite locked file ${entry.path} with --out (${opts.outPath})`);
      }
      if (outExists) {
        const lockedReal = realpathSync(lockedAbs);
        const lockedStat = statSync(lockedAbs);
        if (outReal === lockedReal || (outStat!.dev === lockedStat.dev && outStat!.ino === lockedStat.ino)) {
          throw new Error(`refusing to overwrite locked file ${entry.path} (same underlying file) with --out (${opts.outPath})`);
        }
      }
    }
    // Also refuse placing --out under root where any locked pattern would re-expand it as an ADDED file on verify.
    const parentAbs = dirname(absOut);
    const resolvedOutForRootCheck = outReal
      ?? (existsSync(parentAbs) ? join(realpathSync(parentAbs), basename(absOut)) : absOut);
    if (isInsideRoot(rootReal, resolvedOutForRootCheck) && resolvedOutForRootCheck !== rootReal) {
      const relOut = toPosix(relative(rootReal, resolvedOutForRootCheck));
      for (const pattern of normalizedPatterns) {
        const covered = GLOB_META_RE.test(pattern)
          ? new Bun.Glob(pattern).match(relOut)
          : (relOut === pattern || relOut.startsWith(`${pattern}/`));
        if (covered) {
          throw new Error(
            `refusing to write lockfile inside locked pattern ${JSON.stringify(pattern)} (${relOut}); place --out outside locked files/directories`,
          );
        }
      }
    }
    mkdirSync(parentAbs, { recursive: true });
    const tmpOut = join(parentAbs, `.${basename(absOut)}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
    try {
      writeFileSync(tmpOut, JSON.stringify(manifest, null, 2) + '\n');
      renameSync(tmpOut, absOut);
    } catch (err) {
      try { rmSync(tmpOut, { force: true }); } catch { /* ignore cleanup error */ }
      throw err;
    }
  }

  return manifest;
}

export interface VerifyGraderLockOptions {
  /** Lockfile path OR already-parsed manifest object. */
  lockPath?: string;
  manifest?: GraderLockManifest;
  /** Root directory to verify against (defaults to process.cwd()). */
  root?: string;
}

/**
 * Re-hash every locked file and re-scan every locked pattern beneath root.
 * Fails closed on any modification, deletion, added file matching locked patterns, symlink escape,
 * non-regular file swap, or lock manifest self-hash tampering.
 */
export function verifyGraderLock(opts: VerifyGraderLockOptions): GraderLockVerifyReport {
  let manifest: GraderLockManifest;
  let lockPathAbs: string | null = null;
  if (opts.lockPath) {
    lockPathAbs = resolve(opts.lockPath);
    if (!existsSync(lockPathAbs)) {
      throw new Error(`lockfile not found: ${lockPathAbs}`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(lockPathAbs, 'utf8')) as unknown;
    } catch (err) {
      throw new Error(`invalid JSON in lockfile ${lockPathAbs}: ${err instanceof Error ? err.message : String(err)}`);
    }
    manifest = GraderLockManifestSchema.parse(raw);
  } else if (opts.manifest) {
    manifest = GraderLockManifestSchema.parse(opts.manifest);
  } else {
    throw new Error('verifyGraderLock requires either lockPath or manifest');
  }

  const rootAbs = resolve(opts.root ?? process.cwd());
  if (!existsSync(rootAbs)) {
    throw new Error(`root directory not found: ${rootAbs}`);
  }
  const rootReal = realpathSync(rootAbs);

  const expectedManifestSha = computeManifestSha256(manifest.patterns, manifest.files);
  const manifestTampered = expectedManifestSha !== manifest.manifest_sha256;

  const modified: Array<{ path: string; expected_sha256: string; actual_sha256: string; expected_bytes: number; actual_bytes: number }> = [];
  const modeChanged: Array<{
    path: string;
    expected_executable: boolean;
    actual_executable: boolean;
    expected_exec_mode: number;
    actual_exec_mode: number;
  }> = [];
  const missing: Array<{ path: string; expected_sha256: string }> = [];
  const addedMap = new Map<string, { actual_sha256: string; actual_bytes: number }>();
  const symlinkEscapeMap = new Map<string, string>();
  const nonRegularMap = new Map<string, string>();
  const lockedByPath = new Map<string, LockedFileEntry>();
  const verifiedSet = new Set<string>();
  const modifiedPaths = new Set<string>();
  const modeChangedPaths = new Set<string>();

  // 1. Verify every locked path directly.
  for (const entry of manifest.files) {
    lockedByPath.set(entry.path, entry);
    const inspected = inspectPathUnderRoot(rootReal, entry.path);
    if (inspected.kind === 'symlink_escape') {
      symlinkEscapeMap.set(entry.path, inspected.detail);
    } else if (inspected.kind === 'missing') {
      missing.push({ path: entry.path, expected_sha256: entry.sha256 });
    } else if (inspected.kind === 'directory' || inspected.kind === 'non_regular') {
      nonRegularMap.set(entry.path, inspected.kind === 'directory' ? 'locked regular file replaced with directory' : inspected.detail);
    } else {
      const contentChanged = inspected.sha256 !== entry.sha256;
      const execChanged = inspected.exec_mode !== entry.exec_mode || inspected.executable !== entry.executable;
      const linkChanged =
        inspected.symlink_target !== entry.symlink_target ||
        inspected.canonical_path !== entry.canonical_path;
      if (contentChanged) {
        modifiedPaths.add(entry.path);
        modified.push({
          path: entry.path,
          expected_sha256: entry.sha256,
          actual_sha256: inspected.sha256,
          expected_bytes: entry.bytes,
          actual_bytes: inspected.bytes,
        });
      }
      if (execChanged) {
        modeChangedPaths.add(entry.path);
        modeChanged.push({
          path: entry.path,
          expected_executable: entry.executable,
          actual_executable: inspected.executable,
          expected_exec_mode: entry.exec_mode,
          actual_exec_mode: inspected.exec_mode,
        });
      }
      if (linkChanged) {
        const detail = entry.symlink_target === null && inspected.symlink_target !== null
          ? `locked regular file replaced with symlink (-> ${inspected.symlink_target}, resolves to ${inspected.canonical_path})`
          : entry.symlink_target !== null && inspected.symlink_target === null
            ? `locked symlink (-> ${entry.symlink_target}) replaced with regular file`
            : `resolved path or symlink target changed (expected canonical=${entry.canonical_path} link=${String(entry.symlink_target)}, got canonical=${inspected.canonical_path} link=${String(inspected.symlink_target)})`;
        nonRegularMap.set(entry.path, detail);
      }
      if (!contentChanged && !execChanged && !linkChanged) {
        verifiedSet.add(entry.path);
      }
    }
  }

  // 2. Re-expand every locked pattern to catch newly added files, escaping symlinks, and any concurrent drift on locked files.
  for (const rawPattern of manifest.patterns) {
    let pattern: string;
    try {
      pattern = normalizeSafeRelativePattern(rawPattern);
    } catch (err) {
      symlinkEscapeMap.set(rawPattern, err instanceof Error ? err.message : String(err));
      continue;
    }
    const res = expandPatternSafe(rootReal, pattern);
    for (const [p, detail] of res.symlinkEscapes.entries()) {
      if (!symlinkEscapeMap.has(p)) symlinkEscapeMap.set(p, detail);
    }
    for (const [p, detail] of res.nonRegular.entries()) {
      if (!nonRegularMap.has(p)) nonRegularMap.set(p, detail);
    }
    for (const [relPath, meta] of res.files.entries()) {
      const entry = lockedByPath.get(relPath);
      if (!entry) {
        addedMap.set(relPath, { actual_sha256: meta.sha256, actual_bytes: meta.bytes });
      } else {
        if (meta.sha256 !== entry.sha256 && !modifiedPaths.has(relPath)) {
          modifiedPaths.add(relPath);
          verifiedSet.delete(relPath);
          modified.push({
            path: relPath,
            expected_sha256: entry.sha256,
            actual_sha256: meta.sha256,
            expected_bytes: entry.bytes,
            actual_bytes: meta.bytes,
          });
        }
        if ((meta.exec_mode !== entry.exec_mode || meta.executable !== entry.executable) && !modeChangedPaths.has(relPath)) {
          modeChangedPaths.add(relPath);
          verifiedSet.delete(relPath);
          modeChanged.push({
            path: relPath,
            expected_executable: entry.executable,
            actual_executable: meta.executable,
            expected_exec_mode: entry.exec_mode,
            actual_exec_mode: meta.exec_mode,
          });
        }
        if ((meta.symlink_target !== entry.symlink_target || meta.canonical_path !== entry.canonical_path) && !nonRegularMap.has(relPath)) {
          verifiedSet.delete(relPath);
          nonRegularMap.set(
            relPath,
            `resolved path or symlink target changed during pattern verification (expected canonical=${entry.canonical_path}, got ${meta.canonical_path})`,
          );
        }
      }
    }
  }
  const verifiedFiles = verifiedSet.size;

  modified.sort((a, b) => comparePosix(a.path, b.path));
  modeChanged.sort((a, b) => comparePosix(a.path, b.path));
  missing.sort((a, b) => comparePosix(a.path, b.path));
  const added = [...addedMap.entries()]
    .sort(([a], [b]) => comparePosix(a, b))
    .map(([path, meta]) => ({ path, ...meta }));
  const symlinkEscapes = [...symlinkEscapeMap.entries()]
    .sort(([a], [b]) => comparePosix(a, b))
    .map(([path, detail]) => ({ path, detail }));
  const nonRegular = [...nonRegularMap.entries()]
    .sort(([a], [b]) => comparePosix(a, b))
    .map(([path, detail]) => ({ path, detail }));

  const ok =
    !manifestTampered &&
    modified.length === 0 &&
    modeChanged.length === 0 &&
    missing.length === 0 &&
    added.length === 0 &&
    symlinkEscapes.length === 0 &&
    nonRegular.length === 0;

  return GraderLockVerifyReportSchema.parse({
    schema: GRADER_LOCK_VERIFY_SCHEMA,
    scope: GRADER_LOCK_SCOPE,
    verdict: ok ? 'pass' : 'fail',
    checked_at: new Date().toISOString(),
    lock_path: lockPathAbs
      ? (isInsideRoot(rootReal, lockPathAbs) ? toPosix(relative(rootReal, lockPathAbs)) : lockPathAbs)
      : null,
    root: rootReal,
    locked_files: manifest.files.length,
    verified_files: verifiedFiles,
    manifest_tampered: manifestTampered,
    modified,
    mode_changed: modeChanged,
    missing,
    added,
    symlink_escapes: symlinkEscapes,
    non_regular: nonRegular,
  });
}

export function formatGraderLockVerifySummary(report: GraderLockVerifyReport): string {
  const lines = [
    `grader-lock verify: ${report.verdict.toUpperCase()} (${report.verified_files}/${report.locked_files} verified, modified=${report.modified.length}, mode_changed=${report.mode_changed.length}, missing=${report.missing.length}, added=${report.added.length}, symlink_escapes=${report.symlink_escapes.length}, non_regular=${report.non_regular.length})`,
  ];
  if (report.manifest_tampered) {
    lines.push('  FAIL [manifest_tampered]: lockfile manifest_sha256 does not match its patterns and files');
  }
  for (const m of report.modified) {
    lines.push(`  MODIFIED ${m.path}: expected ${m.expected_sha256.slice(0, 12)}, got ${m.actual_sha256.slice(0, 12)}`);
  }
  for (const mc of report.mode_changed) {
    lines.push(
      `  MODE_CHANGED ${mc.path}: expected exec_mode=0o${mc.expected_exec_mode.toString(8).padStart(3, '0')}, got exec_mode=0o${mc.actual_exec_mode.toString(8).padStart(3, '0')}`,
    );
  }
  for (const m of report.missing) {
    lines.push(`  MISSING ${m.path}: expected ${m.expected_sha256.slice(0, 12)}`);
  }
  for (const a of report.added) {
    lines.push(`  ADDED ${a.path}: ${a.actual_sha256.slice(0, 12)}`);
  }
  for (const s of report.symlink_escapes) {
    lines.push(`  SYMLINK_ESCAPE ${s.path}: ${s.detail}`);
  }
  for (const n of report.non_regular) {
    lines.push(`  NON_REGULAR ${n.path}: ${n.detail}`);
  }
  return lines.join('\n');
}

// ---- CLI -----------------------------------------------------------------------------------------------------------

function usage(): string {
  return [
    'Usage:',
    '  bun scripts/eval-rigor/grader-lock.ts lock --files <glob|path...> --out <lock.json> [--root <dir>] [--label <name>] [--json]',
    '  bun scripts/eval-rigor/grader-lock.ts verify --lock <lock.json> [--root <dir>] [--json]',
  ].join('\n');
}

function parseCliArgs(argv: string[]) {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    return { command: 'help' as const, singles: new Map<string, string>(), files: [] as string[], flags: new Set<string>() };
  }
  const command = argv[0]!;
  if (command !== 'lock' && command !== 'verify') {
    throw new Error(`unknown subcommand: ${command} (expected lock or verify)`);
  }

  const singles = new Map<string, string>();
  const files: string[] = [];
  const flags = new Set<string>();
  const singleFlags = new Set(['--out', '--lock', '--root', '--label']);
  const boolFlags = new Set(['--json', '--help', '-h']);

  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (boolFlags.has(a)) {
      flags.add(a);
    } else if (a === '--files') {
      let consumed = 0;
      while (i + 1 < argv.length) {
        const next = argv[i + 1]!;
        if (next === '--files' || singleFlags.has(next) || boolFlags.has(next) || next.startsWith('--')) break;
        if (next === '') throw new Error('empty path after --files');
        files.push(next);
        i++;
        consumed++;
      }
      if (consumed === 0) throw new Error('missing path or glob after --files');
    } else if (singleFlags.has(a)) {
      const next = argv[i + 1];
      if (next === undefined || next === '' || next === '--files' || singleFlags.has(next) || boolFlags.has(next)) {
        throw new Error(`missing value for ${a}`);
      }
      singles.set(a, next);
      i++;
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }

  return { command, singles, files, flags };
}

if (import.meta.main) {
  try {
    const parsed = parseCliArgs(process.argv.slice(2));
    if (parsed.command === 'help' || parsed.flags.has('--help') || parsed.flags.has('-h')) {
      console.log(usage());
      process.exitCode = 0;
    } else if (parsed.command === 'lock') {
      const outPath = parsed.singles.get('--out');
      if (!outPath) throw new Error('lock requires --out <lock.json>');
      if (parsed.files.length === 0) throw new Error('lock requires --files <glob|path...>');
      const manifest = createGraderLock({
        files: parsed.files,
        root: parsed.singles.get('--root'),
        outPath,
        label: parsed.singles.get('--label'),
      });
      if (parsed.flags.has('--json')) {
        process.stdout.write(JSON.stringify(manifest, null, 2) + '\n');
      } else {
        console.log(
          `grader-lock: locked ${manifest.files.length} file(s) from ${manifest.patterns.length} pattern(s) -> ${outPath} (manifest ${manifest.manifest_sha256.slice(0, 12)})`,
        );
      }
      process.exitCode = 0;
    } else {
      const lockPath = parsed.singles.get('--lock');
      if (!lockPath) throw new Error('verify requires --lock <lock.json>');
      const report = verifyGraderLock({
        lockPath,
        root: parsed.singles.get('--root'),
      });
      if (parsed.flags.has('--json')) {
        process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      } else {
        console.log(formatGraderLockVerifySummary(report));
      }
      process.exitCode = report.verdict === 'pass' ? 0 : 1;
    }
  } catch (err) {
    console.error(`grader-lock: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 2;
  }
}
