#!/usr/bin/env bun
// The gstack fingerprints audit.ts reads to measure gstack exposure in a frontier Harbor run's gstack build-check cells
// (the delivery block of harness_settings.json has kind build-check): what each harness lists, what each gstack skill's
// body looks like, gstack's start-hook note and its telemetry and update hosts, for what gstack's own
// ./setup --host hermes and ./setup --host openclaw write from the pinned gstack commit.
//
//   bun scripts/frontier-harbor/gstack-fingerprints.ts --gstack <gstack checkout at the pinned commit> [--trees <dir>] [--out <json>]
//
// The trees are what setup wrote: <dir>/hermes is HERMES_HOME and <dir>/openclaw is OpenClaw's state folder (~/.openclaw).
// Without --trees the script makes them itself: it runs SETUP_RECIPE in a debian:bookworm-slim container for each host,
// with the checkout mounted read-only, laid out as delivery.py's bundle install lays it out (bundle_install): the gstack
// checkout at <BUNDLE_DIR>/gstack, Bun at delivery-pin.json bundle.bun.version (gstack's GSTACK_BUN_TESTED) under
// <BUNDLE_DIR>/bun and linked to /usr/local/bin/bun, the bundle's gstack-config keys and unattended session, then
// (cd <BUNDLE_DIR>/gstack && ./setup --host <h> <bundle.setup_flags>) with HERMES_HOME=/tmp/hermes for Hermes. Setup
// writes the checkout's own path into the skill files, so the fingerprints come from that exact path. The harness binaries
// are not in the container, so setup reports the start hook as written but not activated; the skill files are complete.
// Then, per host:
//   names    every skill setup wrote: its canonical name (the frontmatter name without the gstack- prefix, so Hermes
//            gstack-build-check and OpenClaw build-check are build-check) and the frontmatter name the harness uses.
//   listed   for each skill the harness lists (a SKILL.md at the top of its skills folder: Hermes skills/gstack/<s>/,
//            OpenClaw skills/<s>/), the first LEAD characters of its frontmatter description, whitespace collapsed.
//   bodies   for each skill, up to PER_SKILL fingerprints (audit.ts key of the norm()ed line) of its SKILL.md body lines, in
//            body order, that are at least MIN_LINE characters, appear in no other skill's files of the host, are not a line
//            of any description, and name no install path (the trees, BUNDLE_DIR, /tmp/hermes, .openclaw). A skill's
//            files are every SKILL.md of it, longest first (OpenClaw keeps a short listed entry file and the full copy under
//            skills/gstack/skills/).
// start_note: START_NOTE of the checkout's lib/harness-start-hook.ts, checked against the note.txt setup wrote for each host.
// telemetry_hosts: the gstack telemetry, sync and update hosts the checkout names (supabase/config.sh and the
// garrytan/gstack URLs of bin/gstack-telemetry-sync, bin/gstack-update-check and bin/gstack-community-dashboard).
// audit.ts refuses a build-check trial whose delivery block installed another gstack commit.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { BODY_NEEDED, BUNDLE_DIR, DEFAULT_GSTACK_FINGERPRINTS, GSTACK_CHECKOUT, key, norm, type GstackFingerprints, type GstackHostFingerprints } from './audit.ts';

export const HOSTS = ['hermes', 'openclaw'] as const;
export const SKILL_SETS: Record<(typeof HOSTS)[number], string> = { hermes: 'all', openclaw: 'hybrid' };
const LEAD = 40;
const MIN_LINE = 40;
const PER_SKILL = 8;
const IMAGE = 'debian:bookworm-slim';
const INSTALL_PATHS = [BUNDLE_DIR, '/tmp/hermes', '.openclaw'];
/** The bundle install's pins (delivery-pin.json bundle): Bun, setup flags, gstack-config keys and session. */
const BUNDLE = (JSON.parse(readFileSync(join(import.meta.dir, 'delivery-pin.json'), 'utf8')) as { bundle: { bun: { version: string }; setup_flags: string[]; config: Record<string, string>; session: Record<string, string> } }).bundle;
const HOST_FILES = ['supabase/config.sh', 'bin/gstack-telemetry-sync', 'bin/gstack-update-check', 'bin/gstack-community-dashboard'];
const SKILLS_ROOT: Record<(typeof HOSTS)[number], string> = { hermes: 'skills/gstack', openclaw: 'skills' };
const NOTE_FILE: Record<(typeof HOSTS)[number], string> = { hermes: 'plugins/gstack-start/note.txt', openclaw: 'extensions/gstack-start/note.txt' };

const kv = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => k + '=' + v).join(' ');
/** Runs in the container as root: $1 the host, $2 the commit. /src is the checkout, /out the trees. */
export const SETUP_RECIPE = [
  'set -eu',
  'apt-get update -qq >/dev/null && apt-get install -y -qq git curl unzip ca-certificates >/dev/null',
  "git config --global --add safe.directory '*'",
  `B=${BUNDLE_DIR}; mkdir -p "$B" && git clone -q /src "$B/gstack" && cd "$B/gstack" && git checkout -q "$2"`,
  `curl -fsSL https://bun.sh/install | BUN_INSTALL="$B/bun" bash -s bun-v${BUNDLE.bun.version} >/dev/null && ln -sf "$B/bun/bin/bun" /usr/local/bin/bun && ln -sf "$B/bun/bin/bunx" /usr/local/bin/bunx`,
  `export PATH="$B/bun/bin:$PATH" ${kv(BUNDLE.session)}`,
  'mkdir -p "$GSTACK_STATE_ROOT" && bun install --frozen-lockfile >/dev/null',
  `for kv in ${kv(BUNDLE.config)}; do "$B/gstack/bin/gstack-config" set "${'$'}{kv%%=*}" "${'$'}{kv#*=}" >/dev/null; done`,
  'if [ "$1" = hermes ]; then export HERMES_HOME=/tmp/hermes; fi',
  `(cd "$B/gstack" && ./setup --host "$1" ${BUNDLE.setup_flags.join(' ')}) > "/out/$1-setup.log" 2>&1`,
  'if [ "$1" = hermes ]; then root=/tmp/hermes; else root=$HOME/.openclaw; fi',
  'mkdir -p "/out/$1" && cp -a "$root/." "/out/$1/" && chmod -R a+rwX /out',
].join('\n');

/** The frontmatter name and description of a SKILL.md, and its body lines. */
export function parseSkill(text: string): { name: string; description: string; body: string[] } {
  const lines = text.split('\n');
  const end = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
  const front = end > 0 ? lines.slice(1, end) : [];
  let name = '', description: string[] = [];
  for (let i = 0; i < front.length; i++) {
    const m = /^(name|description):\s*(.*)$/.exec(front[i]!);
    if (!m) continue;
    if (m[1] === 'name') { name = m[2]!.trim().replace(/^["']|["']$/g, ''); continue; }
    if (!/^[|>][-+]?$/.test(m[2]!.trim())) { description = [m[2]!.trim().replace(/^["']|["']$/g, '')]; continue; }
    description = [];
    while (i + 1 < front.length && /^\s+\S|^\s*$/.test(front[i + 1]!)) description.push(front[++i]!.trim());
  }
  return { name, description: description.join('\n').trim(), body: lines.slice(end > 0 ? end + 1 : 0) };
}

export const skillName = (name: string) => name.replace(/^gstack-(?=.)/, '');
const squash = (s: string) => s.split(/\s+/).filter(Boolean).join(' ');

function skillFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((e) => {
    const p = join(dir, e);
    return statSync(p).isDirectory() ? skillFiles(p) : e === 'SKILL.md' ? [p] : [];
  });
}

/** Names, listing leads and body fingerprints of one installed host tree (see the header). */
export function hostFingerprints(files: Array<{ text: string; listed: boolean }>, exclude: string[], skillSet: string): GstackHostFingerprints {
  const skills = files.map((f) => ({ ...f, ...parseSkill(f.text) })).map((f) => ({ ...f, skill: skillName(f.name) })).filter((f) => f.skill);
  const descriptionLines = new Set(skills.flatMap((f) => f.description.split('\n').map(norm).filter(Boolean)));
  const owners = new Map<string, Set<string>>();
  for (const f of skills) for (const l of f.body) { const n = norm(l); if (n) owners.set(n, (owners.get(n) ?? new Set()).add(f.skill)); }
  const names: Record<string, string> = {}, listed: Record<string, string> = {};
  for (const f of [...skills].sort((a, b) => (a.skill < b.skill ? -1 : a.skill > b.skill ? 1 : Number(b.listed) - Number(a.listed)))) {
    names[f.skill] ??= f.name;
    if (!f.listed || listed[f.skill]) continue;
    const lead = squash(f.description).slice(0, LEAD).trim();
    if (lead) listed[f.skill] = lead;
  }
  const bodies: Record<string, string[]> = {};
  for (const s of Object.keys(names)) {
    const keys: string[] = [];
    for (const f of skills.filter((x) => x.skill === s).sort((a, b) => b.text.length - a.text.length)) for (const l of f.body) {
      const n = norm(l);
      if (keys.length >= PER_SKILL || n.length < MIN_LINE || owners.get(n)!.size > 1 || descriptionLines.has(n) || exclude.some((x) => n.includes(x)) || keys.includes(key(n))) continue;
      keys.push(key(n));
    }
    if (keys.length) bodies[s] = keys;
  }
  return { skill_set: skillSet, names, listed, bodies };
}

/** The gstack telemetry, sync and update hosts a checkout names. */
export function telemetryHosts(checkout: string): string[] {
  const out = new Set<string>();
  for (const f of HOST_FILES.map((x) => join(checkout, x)).filter((x) => existsSync(x))) {
    for (const m of readFileSync(f, 'utf8').matchAll(/https:\/\/([a-z0-9.-]+)(\/(?:repos\/)?garrytan\/gstack)?/gi)) {
      const host = m[1]!.toLowerCase();
      if (host.endsWith('.supabase.co')) out.add(host);
      else if (m[2]) out.add(host + m[2]);
    }
  }
  return [...out].sort();
}

/** START_NOTE of the checkout's start hook. */
export function startNote(checkout: string): string {
  const m = /export const START_NOTE = '((?:[^'\\]|\\.)*)';/.exec(readFileSync(join(checkout, 'lib', 'harness-start-hook.ts'), 'utf8'));
  if (!m) throw new Error(checkout + '/lib/harness-start-hook.ts has no START_NOTE');
  return m[1]!.replace(/\\(.)/g, '$1');
}

const bunTested = (checkout: string) => /^GSTACK_BUN_TESTED="([\d.]+)"/m.exec(readFileSync(join(checkout, 'bin', 'gstack-bun-version.sh'), 'utf8'))?.[1] ?? null;

/** Runs SETUP_RECIPE for each host into <out>/<host>. */
export function setupTrees(checkout: string, commit: string, out: string): void {
  const recipe = join(out, 'setup-recipe.sh');
  writeFileSync(recipe, SETUP_RECIPE + '\n');
  for (const host of HOSTS) {
    const r = spawnSync('docker', ['run', '--rm', '-v', checkout + ':/src:ro', '-v', out + ':/out', '-v', recipe + ':/recipe.sh:ro', IMAGE, 'bash', '/recipe.sh', host, commit], { encoding: 'utf8', timeout: 1_800_000, env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } });
    if (r.status !== 0) throw new Error('setup --host ' + host + ' in ' + IMAGE + ' exited ' + r.status + ': ' + (r.stderr || r.stdout).slice(-500));
  }
}

export function buildFingerprints(checkout: string, trees: string | null): GstackFingerprints {
  const git = (...a: string[]) => spawnSync('git', ['-C', checkout, ...a], { encoding: 'utf8' }).stdout.trim();
  const commit = git('rev-parse', 'HEAD');
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(checkout + ' is not a git checkout of gstack');
  if (git('status', '--porcelain', '--untracked-files=no')) throw new Error(checkout + ' has uncommitted changes; build from a clean checkout of the pinned commit');
  const bun = bunTested(checkout);
  if (bun !== BUNDLE.bun.version) throw new Error(checkout + '/bin/gstack-bun-version.sh tests Bun ' + bun + ', not delivery-pin.json bundle.bun.version ' + BUNDLE.bun.version);
  const scratch = trees ? null : mkdtempSync(join(tmpdir(), 'gstack-fingerprints-'));
  const dir = trees ?? scratch!;
  try {
    if (scratch) setupTrees(checkout, commit, scratch);
    const note = startNote(checkout);
    const hosts: GstackFingerprints['hosts'] = {};
    for (const host of HOSTS) {
      const root = join(dir, host, SKILLS_ROOT[host]);
      const files = skillFiles(root).map((path) => ({ text: readFileSync(path, 'utf8'), listed: relative(root, path).split('/').length === 2 }));
      if (!files.length) throw new Error('setup --host ' + host + ' wrote no SKILL.md under ' + root);
      const written = join(dir, host, NOTE_FILE[host]);
      if (!existsSync(written) || readFileSync(written, 'utf8').trim() !== note) throw new Error(written + ' is not the checkout\'s START_NOTE');
      hosts[host] = hostFingerprints(files, [dir, checkout, ...INSTALL_PATHS], SKILL_SETS[host]);
    }
    return {
      schema: 'frontier-gstack-fingerprints/2',
      gstack: { repo: 'https://github.com/garrytan/gstack', commit, version: readFileSync(join(checkout, 'VERSION'), 'utf8').trim() },
      generated: {
        by: 'scripts/frontier-harbor/gstack-fingerprints.ts',
        how: trees ? 'from trees made by SETUP_RECIPE' : 'SETUP_RECIPE in ' + IMAGE,
        image: IMAGE, bun, bundle_dir: BUNDLE_DIR, install_dir: GSTACK_CHECKOUT, session: kv(BUNDLE.session), config: kv(BUNDLE.config),
        commands: Object.fromEntries(HOSTS.map((h) => [h, (h === 'hermes' ? 'HERMES_HOME=/tmp/hermes ' : '') + '(cd ' + GSTACK_CHECKOUT + ' && ' + ['./setup', '--host', h, ...BUNDLE.setup_flags].join(' ') + ')'])),
        trees: { hermes: '/tmp/hermes (HERMES_HOME)', openclaw: '~/.openclaw' },
        note: 'the harness binaries are not in the container, so setup writes the start hook but cannot turn it on; the skill files do not depend on it',
      },
      rule: { key: 'audit.ts key(norm(line)): sha256, 16 hex', lead_chars: LEAD, min_line: MIN_LINE, per_skill: PER_SKILL, body_needed: BODY_NEEDED },
      start_note: note,
      telemetry_hosts: telemetryHosts(checkout),
      hosts,
    };
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const arg = (n: string) => { const i = process.argv.indexOf('--' + n); return i >= 0 ? process.argv[i + 1] : undefined; };
  const checkout = arg('gstack'), out = arg('out') ?? DEFAULT_GSTACK_FINGERPRINTS;
  if (!checkout || !existsSync(join(checkout, 'setup'))) {
    console.error('usage: bun scripts/frontier-harbor/gstack-fingerprints.ts --gstack <gstack checkout at the pinned commit> [--trees <dir with hermes/ and openclaw/>] [--out <json>]');
    process.exit(2);
  }
  try {
    const fp = buildFingerprints(checkout, arg('trees') ?? null);
    writeFileSync(out, JSON.stringify(fp, null, 1) + '\n');
    console.log('gstack-fingerprints: gstack ' + fp.gstack.version + ' at ' + fp.gstack.commit.slice(0, 12) + '; ' + HOSTS.map((h) => h + ' ' + Object.keys(fp.hosts[h]!.names).length + ' skills, ' + Object.keys(fp.hosts[h]!.listed).length + ' listed, ' + Object.keys(fp.hosts[h]!.bodies).length + ' bodies').join('; ') + '; ' + fp.telemetry_hosts.length + ' telemetry hosts');
  } catch (e) { console.error('gstack-fingerprints: refused: ' + (e as Error).message); process.exit(2); }
}
