/**
 * Layer 2 (--gskills): Offline @gskills/core 1.1.0 v4 skill resolver integration.
 *
 * Keeps idle system-prompt token overhead at 0 tokens (no full skill catalog injected).
 * Resolves specialized skills offline (~15ms, $0 LLM) against a local garrytan/gskills
 * checkout (or deterministic JSON fixture catalog for keyless unit tests), and registers
 * an on-demand resolve_skill(query) tool ONLY when flags.gskills === true.
 */

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ExposureRecorder } from '../exposure.ts';
import type { GskillsLayerConfig, IdealHarnessConfig, PiExtensionLike } from '../types.ts';

export interface GskillMatch {
  id: string;
  score: number;
  match_strength: string | null;
  skill_md: string;
  skill_dir: string;
  summary: string;
}

export interface GskillsResolveResult {
  ok: boolean;
  offline: boolean;
  matched: boolean;
  no_skill: boolean;
  resolve_ms: number;
  matches: GskillMatch[];
  error?: string;
}

interface FixtureSkillEntry {
  id: string;
  summary: string;
  triggers: string[];
  skill_md: string;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function resolveFromFixtureCatalog(
  query: string,
  fixturePath: string,
  topK: number,
  minScore: number,
): GskillsResolveResult {
  const t0 = performance.now();
  if (!existsSync(fixturePath)) {
    return {
      ok: false,
      offline: true,
      matched: false,
      no_skill: true,
      resolve_ms: Number((performance.now() - t0).toFixed(2)),
      matches: [],
      error: 'fixture catalog missing: ' + fixturePath,
    };
  }
  const entries = JSON.parse(readFileSync(fixturePath, 'utf8')) as FixtureSkillEntry[];
  const qLower = query.toLowerCase();
  const qTokens = new Set(tokenize(query));
  const scored: GskillMatch[] = [];

  for (const entry of entries) {
    let score = 0;
    let strength: string | null = null;
    if (qLower.includes(entry.id.toLowerCase())) {
      score += 10;
      strength = 'name';
    }
    for (const trig of entry.triggers) {
      if (qLower.includes(trig.toLowerCase())) {
        score += 8;
        strength = strength ?? 'triggers';
      } else {
        const trigTokens = tokenize(trig);
        const hits = trigTokens.filter((tok) => qTokens.has(tok)).length;
        if (trigTokens.length > 0 && hits >= Math.max(2, Math.ceil(trigTokens.length * 0.6))) {
          score += 3 + hits;
          strength = strength ?? 'triggers';
        }
      }
    }
    const sumHits = tokenize(entry.summary).filter((tok) => qTokens.has(tok)).length;
    score += Math.min(4, sumHits * 0.75);
    if (score >= minScore) {
      scored.push({
        id: entry.id,
        score: Number(score.toFixed(4)),
        match_strength: strength ?? 'body',
        skill_md: entry.skill_md,
        skill_dir: resolve(entry.skill_md, '..'),
        summary: entry.summary,
      });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const top = scored.slice(0, topK);
  return {
    ok: true,
    offline: true,
    matched: top.length > 0,
    no_skill: top.length === 0,
    resolve_ms: Number((performance.now() - t0).toFixed(2)),
    matches: top,
  };
}

function syncStandaloneView(repoDir: string, skillsViewDir: string, includeBrain: boolean): number {
  const skillsRoot = join(repoDir, 'skills');
  const brainModesPath = join(repoDir, 'brain-modes.json');
  const bm = JSON.parse(readFileSync(brainModesPath, 'utf8')) as {
    skills?: Record<string, string | { brain_mode?: string }>;
  } & Record<string, string | { brain_mode?: string }>;
  const skillMap = bm.skills ?? bm;
  const wanted = Object.entries(skillMap)
    .filter(([, meta]) => includeBrain || (typeof meta === 'string' ? meta === 'none' : meta?.brain_mode === 'none'))
    .map(([slug]) => slug)
    .sort();
  mkdirSync(skillsViewDir, { recursive: true });
  const wantedSet = new Set(wanted);
  for (const existing of readdirSync(skillsViewDir)) {
    if (!wantedSet.has(existing)) {
      rmSync(join(skillsViewDir, existing), { recursive: true, force: true });
    }
  }
  for (const slug of wanted) {
    const target = join(skillsRoot, slug);
    const link = join(skillsViewDir, slug);
    if (!existsSync(join(target, 'SKILL.md'))) continue;
    try {
      if (lstatSync(link).isSymbolicLink() && readlinkSync(link) === target) continue;
      rmSync(link, { recursive: true, force: true });
    } catch {
      // Link absent.
    }
    symlinkSync(target, link, 'dir');
  }
  return wanted.length;
}

export async function resolveOfflineGskills(
  query: string,
  cfg: GskillsLayerConfig,
  opts?: { topK?: number; minScore?: number },
): Promise<GskillsResolveResult> {
  const trimmed = query.trim();
  const topK = Math.min(10, Math.max(1, opts?.topK ?? cfg.topK));
  const minScore = opts?.minScore ?? cfg.minScore;
  if (!trimmed) {
    return { ok: true, offline: true, matched: false, no_skill: true, resolve_ms: 0, matches: [] };
  }

  if (cfg.fixtureCatalogPath) {
    return resolveFromFixtureCatalog(trimmed, cfg.fixtureCatalogPath, topK, minScore);
  }

  const t0 = performance.now();
  const repoDir = cfg.repoDir ?? join(homedir(), '.gskills', 'repo');
  const resolverPath = join(repoDir, 'lib', 'core', 'resolver.js');
  if (!existsSync(resolverPath)) {
    return {
      ok: false,
      offline: true,
      matched: false,
      no_skill: true,
      resolve_ms: Number((performance.now() - t0).toFixed(2)),
      matches: [],
      error: 'offline gskills repo unavailable at ' + repoDir,
    };
  }

  try {
    const stateRoot = cfg.stateRoot ?? join(tmpdir(), 'he-ideal-gskills-state');
    const catalogName = cfg.includeBrain ? 'ideal-all' : 'ideal-standalone';
    const skillsViewDir = join(stateRoot, 'views', catalogName);
    mkdirSync(stateRoot, { recursive: true });
    const configFile = join(stateRoot, 'config.json');
    if (!existsSync(configFile)) {
      writeFileSync(
        configFile,
        JSON.stringify({ skills: { resolver: { enabled: true, harnesses: ['codex'], top_k: topK } } }, null, 2) + '\n',
        { mode: 0o600 },
      );
    }

    const resolverUrl = pathToFileURL(resolverPath).href;
    const mod = (await import(resolverUrl)) as {
      buildSkillIndex: (args: unknown, opts: unknown) => Promise<unknown>;
      catalogStatus: (name: string, opts: unknown) => Promise<{ fresh?: boolean; index_verified?: boolean }>;
      resolveSkills: (input: { message: string }, opts: unknown) => Promise<any>;
    };

    const runtime = {
      hostId: 'ideal-harness-pi',
      hostVersion: '1.0.0',
      rebuildCommandPrefix: ['gskills'],
      allowedRebuildPrefixes: ['gskills'],
      paths: {
        stateRoot,
        configFile,
        claudeUserSettings: join(stateRoot, 'unused-claude.json'),
        claudeManagedSettings: [],
        claudeUserSkillsDir: join(stateRoot, 'unused-claude-skills'),
        codexHooksFile: join(stateRoot, 'unused-codex-hooks.json'),
        codexConfigFile: join(stateRoot, 'unused-codex-config.toml'),
        codexManagedHooks: [],
      },
    };

    syncStandaloneView(repoDir, skillsViewDir, cfg.includeBrain);
    const status = await mod.catalogStatus(catalogName, { runtime });
    if (!status?.fresh || !status?.index_verified) {
      await mod.buildSkillIndex({ catalog: catalogName, harness: 'codex', dirs: [skillsViewDir] }, { runtime });
    }

    const tResolve0 = performance.now();
    const res = await mod.resolveSkills({ message: trimmed }, { runtime, catalogs: [catalogName], offline: true, topK });
    const resolveMs = Number((performance.now() - tResolve0).toFixed(2));
    const outObj = res?.output ?? res ?? {};
    const rawSuggestions: Array<any> = outObj.no_skill ? [] : (outObj.suggestions ?? []);
    const skillsRoot = join(repoDir, 'skills');

    const matches: GskillMatch[] = rawSuggestions
      .slice(0, topK)
      .map((s) => {
        const id = String(s.id ?? s.name ?? '');
        const score = typeof s.score === 'number' ? Number(s.score.toFixed(4)) : 0;
        return {
          id,
          score,
          match_strength: typeof s.match_strength === 'string' ? s.match_strength : null,
          skill_md: join(skillsRoot, id, 'SKILL.md'),
          skill_dir: join(skillsRoot, id),
          summary: String(s.summary ?? ''),
        };
      })
      .filter((m) => m.id.length > 0 && m.score >= minScore);

    return {
      ok: true,
      offline: true,
      matched: matches.length > 0,
      no_skill: matches.length === 0,
      resolve_ms: resolveMs,
      matches,
    };
  } catch (err) {
    return {
      ok: false,
      offline: true,
      matched: false,
      no_skill: true,
      resolve_ms: Number((performance.now() - t0).toFixed(2)),
      matches: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function formatResolvedSkillHint(matches: readonly GskillMatch[]): string {
  const lines = [
    '## On-demand matched skill (offline @gskills/core resolver)',
    'A specialized workflow matched this request. Read its SKILL.md if it applies before editing:',
  ];
  for (const m of matches.slice(0, 2)) {
    lines.push('- ' + m.id + ' (score ' + m.score + '): ' + m.summary + ' -> read ' + m.skill_md);
  }
  return lines.join('\n');
}

export function registerGskillsLayer(
  pi: PiExtensionLike,
  config: IdealHarnessConfig,
  recorder: ExposureRecorder,
): { resolveQuery: (query: string, topK?: number) => Promise<GskillsResolveResult> } | null {
  if (!config.flags.gskills) return null;

  const matchedSkillPaths = new Set<string>();

  const resolveQuery = async (query: string, topK?: number, source: 'prompt' | 'tool' = 'tool') => {
    const result = await resolveOfflineGskills(query, config.gskills, { topK });
    for (const m of result.matches) matchedSkillPaths.add(resolve(m.skill_md));
    recorder.record('gskills_resolved', 'gskills', {
      source,
      ok: result.ok,
      matched: result.matched,
      resolve_ms: result.resolve_ms,
      matched_ids: result.matches.map((m) => m.id),
      top_score: result.matches[0]?.score ?? 0,
      ...(result.error ? { error: result.error } : {}),
    });
    return result;
  };

  pi.on('before_agent_start', async (event: { messageType?: string; prompt?: string; systemPrompt: string }) => {
    if (event?.messageType !== 'user' || typeof event.prompt !== 'string' || !event.prompt.trim()) {
      return undefined;
    }
    const res = await resolveQuery(event.prompt, config.gskills.topK, 'prompt');
    if (!res.matched) return undefined;
    const hint = formatResolvedSkillHint(res.matches);
    return { systemPrompt: event.systemPrompt + '\n\n' + hint };
  });

  pi.on('tool_call', (event: { toolName?: string; input?: Record<string, unknown> }) => {
    if (event?.toolName !== 'read' || typeof event.input?.path !== 'string') return undefined;
    const p = resolve(config.workspaceDir, event.input.path);
    if (matchedSkillPaths.has(p) || p.endsWith('/SKILL.md')) {
      recorder.record('gskills_skill_read', 'gskills', { path: p });
    }
    return undefined;
  });

  pi.registerTool({
    name: 'resolve_skill',
    label: 'resolve_skill',
    description:
      'Resolve specialized workflow skills offline (~15ms, $0 LLM) for a short task query. Returns matching skill IDs and SKILL.md paths.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Short task query describing the specialized workflow.' },
        top_k: { type: 'integer', minimum: 1, maximum: 5, description: 'Max skills to return (default 3).' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async execute(_callId, params) {
      const query = String(params?.query ?? '');
      const topK = params?.top_k !== undefined ? Number(params.top_k) : config.gskills.topK;
      const res = await resolveQuery(query, topK, 'tool');
      return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }], isError: !res.ok };
    },
  });
  recorder.noteRegisteredTool('resolve_skill');

  return { resolveQuery };
}
