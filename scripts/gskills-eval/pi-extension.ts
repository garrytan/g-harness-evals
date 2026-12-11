/**
 * Standalone Pi 1.5.0 pre-turn @gskills/core resolver extension for 4-bucket/4-axis eval trials.
 *
 * Mounts read-only /opt/gskills-repo (ONLY on the gskills treatment arm), requires a valid
 * brain-modes.json manifest when MODE === 'standalone' (fail-closed, never falls back to all),
 * runs @gskills/core resolveSkills on before_agent_start, preserves composed required_by +
 * sections metadata without slicing helpers, and emits a single pre-turn JSON event onto
 * Pi's stdout stream BEFORE the first LLM turn (so host-captured telemetry cannot be forged
 * by later agent tool actions).
 */

import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

interface PiApiLike {
  on(event: string, handler: (...args: any[]) => any): void;
}

const TRACE_PATH = process.env.GSKILLS_TRACE_PATH ?? '/harness-state/gskills-trace.jsonl';
const REPO_DIR = process.env.GSKILLS_REPO_DIR ?? '/opt/gskills-repo';
const STATE_ROOT = process.env.GSKILLS_STATE_ROOT ?? '/harness-state/gskills-state';
const MODE = process.env.GSKILLS_CATALOG_MODE === 'all' ? 'all' : 'standalone';
const TOP_GATE = Number(process.env.GSKILLS_TOP_GATE ?? '0.6');
const TOP_K = Number(process.env.GSKILLS_TOP_K ?? '3');

function emitPreTurnTelemetry(record: Record<string, unknown>): void {
  const payload = { type: 'gskills_eval_resolve', at: new Date().toISOString(), ...record };
  try {
    // Pi 1.5.0 --mode json routes extension writes to stderr; host freezes pre-turn stderr before first assistant message.
    process.stderr.write(JSON.stringify(payload) + '\n');
  } catch {
    // Non-fatal stdout write failure.
  }
  // Optional debug mirror (never trusted by host scorer; host reads pre-turn stdout only).
  try {
    mkdirSync(join(TRACE_PATH, '..'), { recursive: true });
    appendFileSync(TRACE_PATH, JSON.stringify(payload) + '\n', 'utf8');
  } catch {
    // Non-fatal debug trace write failure.
  }
}

function syncView(repoDir: string, viewDir: string): number {
  const skillsRoot = join(repoDir, 'skills');
  const bmPath = join(repoDir, 'brain-modes.json');
  let slugs: string[] = [];
  if (MODE === 'standalone') {
    if (!existsSync(bmPath)) {
      throw new Error('standalone mode requires brain-modes.json in gskills repo: ' + repoDir);
    }
    const raw = JSON.parse(readFileSync(bmPath, 'utf8')) as { skills?: Record<string, any> } & Record<string, any>;
    const map = raw.skills ?? raw;
    slugs = Object.entries(map)
      .filter(([, v]) => (typeof v === 'string' ? v === 'none' : v?.brain_mode === 'none'))
      .map(([k]) => k)
      .sort();
  } else {
    slugs = readdirSync(skillsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(skillsRoot, d.name, 'SKILL.md')))
      .map((d) => d.name)
      .sort();
  }
  const VALID_SLUG = /^[a-z0-9][a-z0-9._-]*$/i;
  mkdirSync(viewDir, { recursive: true });
  let linked = 0;
  for (const slug of slugs) {
    if (!VALID_SLUG.test(slug)) continue;
    const target = join(skillsRoot, slug);
    if (!existsSync(join(target, 'SKILL.md'))) continue;
    const link = join(viewDir, slug);
    try {
      const st = lstatSync(link);
      if (st.isSymbolicLink() && readlinkSync(link) === target) {
        linked += 1;
        continue;
      }
      if (st.isSymbolicLink()) rmSync(link, { force: true });
      else continue;
    } catch {}
    symlinkSync(target, link, 'dir');
    linked += 1;
  }
  return linked;
}

export default function registerGskillsEvalExtension(pi: PiApiLike): void {
  let prepared = false;
  let coreMod: any = null;
  let runtime: any = null;
  const catalogName = 'pi-eval-' + MODE;

  async function ensureIndex(): Promise<void> {
    if (prepared && coreMod && runtime) return;
    const resolverJs = join(REPO_DIR, 'lib', 'core', 'resolver.js');
    if (!existsSync(resolverJs)) {
      throw new Error('resolver.js missing at ' + resolverJs);
    }
    mkdirSync(STATE_ROOT, { recursive: true });
    const configFile = join(STATE_ROOT, 'config.json');
    if (!existsSync(configFile)) {
      writeFileSync(
        configFile,
        JSON.stringify({ skills: { resolver: { enabled: true, harnesses: ['codex'], top_k: TOP_K } } }, null, 2) + '\n',
        { mode: 0o600 },
      );
    }
    const viewDir = join(STATE_ROOT, 'view');
    syncView(REPO_DIR, viewDir);
    coreMod = await import(pathToFileURL(resolverJs).href);
    runtime = {
      hostId: 'pi-gskills-eval',
      hostVersion: '1.0.0',
      rebuildCommandPrefix: ['gskills'],
      allowedRebuildPrefixes: ['gskills'],
      paths: {
        stateRoot: STATE_ROOT,
        configFile,
        claudeUserSettings: join(STATE_ROOT, 'unused-claude.json'),
        claudeManagedSettings: [],
        claudeUserSkillsDir: join(STATE_ROOT, 'unused-claude-skills'),
        codexHooksFile: join(STATE_ROOT, 'unused-codex-hooks.json'),
        codexConfigFile: join(STATE_ROOT, 'unused-codex-config.toml'),
        codexManagedHooks: [],
      },
    };
    const status = await coreMod.catalogStatus(catalogName, { runtime }).catch(() => null);
    if (!status?.fresh || !status?.index_verified) {
      await coreMod.buildSkillIndex({ catalog: catalogName, harness: 'codex', dirs: [viewDir] }, { runtime });
    }
    prepared = true;
  }

  pi.on('before_agent_start', async (event: any) => {
    const prompt = String(event?.prompt ?? '').trim();
    if (!prompt) return undefined;
    try {
      await ensureIndex();
      const t0 = performance.now();
      const res = await coreMod.resolveSkills(
        { message: prompt, harness: 'codex', top_k: TOP_K, top_gate: TOP_GATE },
        { runtime, catalogs: [catalogName], offline: true },
      );
      const ms = Number((performance.now() - t0).toFixed(2));
      const out = res?.output ?? res ?? {};
      const suggestions: Array<any> = out.no_skill ? [] : (out.suggestions ?? []);
      const fired = !out.no_skill && suggestions.length > 0;
      emitPreTurnTelemetry({
        event: 'resolve',
        resolve_ms: ms,
        no_skill: !fired,
        fired,
        top1: suggestions[0]?.id ?? suggestions[0]?.name ?? null,
        suggestions: suggestions.map((s) => ({
          id: String(s.id ?? s.name ?? ''),
          score: Number(s.score ?? 0),
          match_strength: String(s.match_strength ?? ''),
          composed_for: s.composed_for ?? null,
          compose_mode: s.compose_mode ?? null,
          sections: Array.isArray(s.sections) ? s.sections : [],
        })),
      });
      if (!fired) return undefined;

      const lines = [
        '[gskills resolver suggestions - read a SKILL.md only if it clearly matches the user task; ignore for ordinary coding/chat]',
      ];
      for (const s of suggestions) {
        const slug = String(s.id ?? s.name ?? '');
        const skillMd = join(REPO_DIR, 'skills', slug, 'SKILL.md');
        const compTag = s.composed_for
          ? ` [composed ${s.compose_mode ?? 'helper'} for ${s.composed_for}${Array.isArray(s.sections) && s.sections.length ? ' sections: ' + s.sections.join(', ') : ''}]`
          : '';
        lines.push(`- ${slug}${compTag}: ${String(s.summary ?? '').trim()} (read: ${skillMd})`);
      }
      const block = lines.join('\n');
      const curSys = typeof event?.systemPrompt === 'string' ? event.systemPrompt : '';
      return { systemPrompt: curSys ? curSys + '\n\n' + block : block };
    } catch (err) {
      emitPreTurnTelemetry({ event: 'resolve_error', error: err instanceof Error ? err.message : String(err) });
      return undefined;
    }
  });
}
