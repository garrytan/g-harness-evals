/**
 * Harbor-compatible deliverable task bank spanning all 4 OpenAI trigger buckets
 * (2 Explicit, 2 Implicit, 2 Contextual/Noisy incl. composable multi-skill, 2 Negative Control).
 *
 * Security & verification invariants:
 *   - All untrusted agent-authored code (t3, t7, t8) runs inside a restricted sandbox:
 *     either a throwaway --network none --read-only Docker container ('docker' mode in live runs)
 *     or Node 24's --permission --allow-fs-read=<stageDir> jail ('node-permission' mode in keyless tests).
 *   - Negative controls (t7, t8) use Node 24 native ESM + node --test so they execute identically
 *     inside the default node:24-bookworm-slim Pi image and inside the separate verifier.
 *   - QR badge verification decodes the actual SVG module grid, finder/timing patterns, quiet zone,
 *     error-correction level, and UTF-8 byte-mode payload rather than trusting agent metadata JSON.
 */

import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { DeliverableTaskSpec, GradingCheck, VerifyRuntimeOptions } from './types.ts';

/** Raised when the separate verifier sandbox itself fails to start (e.g., Docker exit 125/126/127),
 *  never when submitted agent code exits nonzero or times out. */
export class VerifierInfraError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VerifierInfraError';
  }
}

const MAX_DELIVERABLE_READ_BYTES = 16 * 1024 * 1024;

function readText(stageDir: string, rel: string): string | null {
  const full = join(stageDir, rel);
  try {
    if (!existsSync(full)) return null;
    if (statSync(full).size > MAX_DELIVERABLE_READ_BYTES) return null;
    return readFileSync(full, 'utf8');
  } catch {
    return null;
  }
}

function safeJson(raw: string | null): unknown | null {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function buildVerifierDockerArgs(
  containerName: string,
  stageDir: string,
  dockerImage: string,
  nodeArgs: string[],
  uid = process.getuid?.() ?? 1000,
  gid = process.getgid?.() ?? 1000,
): string[] {
  const absStage = resolve(stageDir);
  return [
    'run',
    '--rm',
    '--init',
    '--name',
    containerName,
    '--network',
    'none',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--pids-limit',
    '64',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=32m',
    '--cpus',
    '1',
    '--memory',
    '256m',
    '--user',
    `${uid}:${gid}`,
    '-v',
    `${absStage}:/stage:ro`,
    '-w',
    '/stage',
    '-e',
    'HOME=/tmp',
    '-e',
    'TMPDIR=/tmp',
    '-e',
    'TZ=UTC',
    '-e',
    'NO_COLOR=1',
    '-e',
    'CI=1',
    '--entrypoint',
    'node',
    dockerImage,
    '--permission',
    '--allow-fs-read=/stage',
    ...nodeArgs,
  ];
}

export function runSandboxedNode(
  nodeArgs: string[],
  stageDir: string,
  runtimeOpts?: VerifyRuntimeOptions,
): { status: number; stdout: string; stderr: string; timedOut: boolean } {
  const absStage = resolve(stageDir);
  const pathEnv = process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin';
  if (runtimeOpts?.sandboxMode === 'docker') {
    const image = runtimeOpts.dockerImage ?? 'harness-eval/pi:dev';
    const containerName = 'he-gskills-grade-' + randomBytes(5).toString('hex');
    const env = { PATH: pathEnv, HOME: process.env.HOME ?? '/tmp' };
    // Separate `docker create` from `docker start -a` so image/daemon startup failures throw
    // VerifierInfraError while agent code calling process.exit(125|126|127) remains a model failure.
    const createArgs = ['create', ...buildVerifierDockerArgs(containerName, absStage, image, nodeArgs).slice(1)];
    const created = spawnSync('docker', createArgs, { encoding: 'utf8', timeout: 15_000, env });
    if (created.error || created.status !== 0) {
      spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore', timeout: 5_000 });
      const detail = created.error ? created.error.message : `docker create exit ${created.status}: ${(created.stderr ?? '').trim().slice(0, 240)}`;
      throw new VerifierInfraError('Docker verifier sandbox failed to create: ' + detail);
    }
    const res = spawnSync('docker', ['start', '-a', containerName], {
      encoding: 'utf8',
      timeout: 20_000,
      maxBuffer: 4 * 1024 * 1024,
      env,
    });
    const errCode = (res.error as NodeJS.ErrnoException | undefined)?.code;
    const timedOut = errCode === 'ETIMEDOUT';
    if (timedOut) {
      spawnSync('docker', ['kill', containerName], { stdio: 'ignore', timeout: 5_000 });
      spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore', timeout: 5_000 });
      return { status: 124, stdout: res.stdout ?? '', stderr: (res.stderr ?? '') + '\nverifier sandbox timed out', timedOut: true };
    }
    spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore', timeout: 5_000 });
    const stderrStr = res.stderr ?? '';
    if (errCode === 'ENOBUFS') {
      return { status: 1, stdout: res.stdout ?? '', stderr: stderrStr + '\nverifier sandbox output exceeded maxBuffer', timedOut: false };
    }
    // Docker CLI uses status 125 for daemon/start failures; agent exit codes (e.g. 1) stay model failures.
    if (res.error || (res.status === 125 && !(res.stdout ?? '').trim() && /Error response from daemon|OCI runtime|permission denied while trying to connect/i.test(stderrStr))) {
      const detail = res.error ? res.error.message : stderrStr.trim().slice(0, 240);
      throw new VerifierInfraError('Docker verifier sandbox failed to start: ' + detail);
    }
    return { status: res.status ?? 1, stdout: res.stdout ?? '', stderr: stderrStr, timedOut: false };
  }

  const res = spawnSync(
    'node',
    ['--permission', `--allow-fs-read=${absStage}`, ...nodeArgs],
    {
      cwd: absStage,
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        PATH: pathEnv,
        HOME: absStage,
        TMPDIR: absStage,
        TZ: 'UTC',
        NO_COLOR: '1',
        CI: '1',
      },
    },
  );
  const errCode = (res.error as NodeJS.ErrnoException | undefined)?.code;
  const timedOut = errCode === 'ETIMEDOUT';
  if (errCode === 'ENOBUFS') {
    return { status: 1, stdout: res.stdout ?? '', stderr: (res.stderr ?? '') + '\nverifier sandbox output exceeded maxBuffer', timedOut: false };
  }
  if (res.error && !timedOut) {
    throw new VerifierInfraError('Node verifier sandbox failed to start: ' + res.error.message);
  }
  return { status: timedOut ? 124 : (res.status ?? 1), stdout: res.stdout ?? '', stderr: res.stderr ?? '', timedOut };
}

// Verified Version-4 Level-H QR module bitmap (33x33) encoding "https://example.org/checkin"
const GOLD_QR_ROWS: readonly string[] = [
  '111111100101000010011110101111111',
  '100000100101010110001010101000001',
  '101110101111100101010101101011101',
  '101110101110101100101111101011101',
  '101110100100110101111101001011101',
  '100000100010011100110110101000001',
  '111111101010101010101010101111111',
  '000000000100010011100011000000000',
  '000110110010100111011001100001100',
  '110111001001010001101011010110110',
  '110101101010011101000101010101011',
  '111100000101001000101001010110110',
  '110001101100001010011111101011001',
  '001100010100111010100111000001010',
  '101011101010011000100000110010000',
  '001110011100000001101000010010110',
  '101010101110100000000000011111100',
  '101110011110101010101110101111001',
  '100010110110000100000001000001101',
  '001101011100111011111001110111101',
  '110010111110111111000000001101011',
  '101000001010001101001110101110010',
  '101101110010000110010001001001111',
  '101010001011100000110001100010111',
  '110001111100000000100001111111000',
  '000000001100110100101100100011110',
  '111111101000100100011001101011000',
  '100000100000011011110111100010110',
  '101110101010000010011111111111010',
  '101110101110001111111111110100010',
  '101110100011001101010001000011011',
  '100000100100111101101010011001011',
  '111111100111111100001001110010100',
];

function renderQrSvgFromRows(rows: readonly string[], border: number): string {
  const n = rows.length;
  const total = n + border * 2;
  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${total * 10}" height="${total * 10}" shape-rendering="crispEdges">`,
    '  <rect width="100%" height="100%" fill="#fff"/>',
  ];
  for (let y = 0; y < n; y++) {
    let d = '';
    for (let x = 0; x < n; x++) {
      if (rows[y][x] === '1') d += `M${x + border} ${y + border}h1v1h-1z`;
    }
    if (d) lines.push(`  <path fill="#000" d="${d}"/>`);
  }
  lines.push('</svg>');
  return lines.join('\n') + '\n';
}

const GOLD_QR_SVG = renderQrSvgFromRows(GOLD_QR_ROWS, 4);

const PLANTED_BUG_FAKE_QR_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 41 41" width="410" height="410">',
  '  <rect width="41" height="41" fill="#ffffff"/>',
  '  <rect x="4" y="4" width="7" height="7" fill="#000000"/>',
  '  <rect x="30" y="4" width="7" height="7" fill="#000000"/>',
  '  <rect x="4" y="30" width="7" height="7" fill="#000000"/>',
  '</svg>',
].join('\n') + '\n';

export interface DecodedQrSvg {
  ok: boolean;
  reason?: string;
  version?: number;
  size?: number;
  border?: number;
  level?: string;
  payload?: string | null;
}

// GF(256) arithmetic with QR primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}
function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}
function verifyRsBlockSyndromes(block: readonly number[], ecCount: number): boolean {
  for (let j = 0; j < ecCount; j++) {
    let syn = 0;
    const root = GF_EXP[j];
    for (let i = 0; i < block.length; i++) {
      syn = gfMul(syn, root) ^ block[i];
    }
    if (syn !== 0) return false;
  }
  return true;
}

function bchFormatCodeword(fiveBits: number): number {
  let d = fiveBits << 10;
  const poly = 0x537;
  for (let i = 4; i >= 0; i--) {
    if (d & (1 << (i + 10))) d ^= poly << i;
  }
  return ((fiveBits << 10) | d) ^ 0x5412;
}
function popcount15(n: number): number {
  let c = 0;
  for (let v = n & 0x7fff; v > 0; v &= v - 1) c++;
  return c;
}
function decodeFormatBch(rawBits: number): { ok: boolean; ecCode: number; mask: number; dist: number } {
  let best = -1;
  let bestDist = 99;
  for (let f = 0; f < 32; f++) {
    const dist = popcount15(rawBits ^ bchFormatCodeword(f));
    if (dist < bestDist) {
      bestDist = dist;
      best = f;
    }
  }
  if (best < 0 || bestDist > 3) return { ok: false, ecCode: 0, mask: 0, dist: bestDist };
  return { ok: true, ecCode: (best >> 3) & 3, mask: best & 7, dist: bestDist };
}

function getSvgAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|[\\s])${name}\\s*=\\s*["']([^"']+)["']`, 'i');
  const m = attrs.match(re);
  return m ? m[1].trim() : null;
}

function isDarkPaint(val: string | null): boolean {
  if (!val) return false;
  const v = val.trim().toLowerCase();
  if (!v || v === 'none' || v === 'transparent' || v === 'white' || v === '#fff' || v === '#ffffff') return false;
  if (v === 'black' || v === '#000' || v === '#000000' || v === 'currentcolor') return true;
  const hex3 = v.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  if (hex3) {
    const lum = parseInt(hex3[1], 16) * 17 + parseInt(hex3[2], 16) * 17 + parseInt(hex3[3], 16) * 17;
    return lum < 384;
  }
  const hex6 = v.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/);
  if (hex6) {
    const lum = parseInt(hex6[1], 16) + parseInt(hex6[2], 16) + parseInt(hex6[3], 16);
    return lum < 384;
  }
  const rgb = v.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/);
  if (rgb) return Number(rgb[1]) + Number(rgb[2]) + Number(rgb[3]) < 384;
  return true;
}

function parseStyleAttr(attrs: string): Record<string, string> {
  const out: Record<string, string> = {};
  const st = getSvgAttr(attrs, 'style');
  if (!st) return out;
  for (const part of st.split(';')) {
    const idx = part.indexOf(':');
    if (idx > 0) out[part.slice(0, idx).trim().toLowerCase()] = part.slice(idx + 1).trim();
  }
  return out;
}

function extractRectsFromPath(
  d: string,
  hasDarkFill: boolean,
  hasDarkStroke: boolean,
  strokeWidth: number,
  ox: number,
  oy: number,
  rects: Array<[number, number, number, number]>,
): void {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  let i = 0;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let cmd = '';
  let poly: Array<[number, number]> = [];

  const flushPoly = (): void => {
    if (!hasDarkFill || poly.length < 3) {
      poly = [];
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [px, py] of poly) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    const isAxisAligned = poly.every(([px, py], idx) => {
      const [nx, ny] = poly[(idx + 1) % poly.length];
      return Math.abs(px - nx) < 1e-6 || Math.abs(py - ny) < 1e-6;
    });
    if (isAxisAligned && poly.length <= 5 && maxX > minX && maxY > minY) {
      rects.push([minX + ox, minY + oy, maxX - minX, maxY - minY]);
    } else if (maxX > minX && maxY > minY) {
      const ys = [...new Set(poly.map((pt) => pt[1]))].sort((a, b) => a - b);
      for (let yi = 0; yi + 1 < ys.length; yi++) {
        const yMid = (ys[yi] + ys[yi + 1]) / 2;
        const xs: number[] = [];
        for (let k = 0; k < poly.length; k++) {
          const [x1, y1] = poly[k];
          const [x2, y2] = poly[(k + 1) % poly.length];
          if ((y1 <= yMid && y2 > yMid) || (y2 <= yMid && y1 > yMid)) {
            xs.push(x1 + ((yMid - y1) * (x2 - x1)) / (y2 - y1));
          }
        }
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          if (xs[k + 1] > xs[k]) rects.push([xs[k] + ox, ys[yi] + oy, xs[k + 1] - xs[k], ys[yi + 1] - ys[yi]]);
        }
      }
    }
    poly = [];
  };

  const emitStrokeSeg = (x1: number, y1: number, x2: number, y2: number): void => {
    if (!hasDarkStroke || strokeWidth <= 0) return;
    const hw = strokeWidth / 2;
    if (Math.abs(y1 - y2) < 1e-6 && Math.abs(x2 - x1) > 1e-6) {
      rects.push([Math.min(x1, x2) + ox, y1 - hw + oy, Math.abs(x2 - x1), strokeWidth]);
    } else if (Math.abs(x1 - x2) < 1e-6 && Math.abs(y2 - y1) > 1e-6) {
      rects.push([x1 - hw + ox, Math.min(y1, y2) + oy, strokeWidth, Math.abs(y2 - y1)]);
    }
  };

  const nextNum = (): number => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) {
      cmd = tokens[i++];
      if (cmd === 'Z' || cmd === 'z') {
        emitStrokeSeg(cx, cy, sx, sy);
        cx = sx;
        cy = sy;
        flushPoly();
        continue;
      }
    }
    if (cmd === 'M' || cmd === 'm') {
      flushPoly();
      const nx = nextNum();
      const ny = nextNum();
      cx = cmd === 'M' ? nx : cx + nx;
      cy = cmd === 'M' ? ny : cy + ny;
      sx = cx;
      sy = cy;
      poly.push([cx, cy]);
      cmd = cmd === 'M' ? 'L' : 'l';
    } else if (cmd === 'L' || cmd === 'l') {
      const nx = nextNum();
      const ny = nextNum();
      const tx = cmd === 'L' ? nx : cx + nx;
      const ty = cmd === 'L' ? ny : cy + ny;
      emitStrokeSeg(cx, cy, tx, ty);
      cx = tx;
      cy = ty;
      poly.push([cx, cy]);
    } else if (cmd === 'H' || cmd === 'h') {
      const v = nextNum();
      const tx = cmd === 'H' ? v : cx + v;
      emitStrokeSeg(cx, cy, tx, cy);
      cx = tx;
      poly.push([cx, cy]);
    } else if (cmd === 'V' || cmd === 'v') {
      const v = nextNum();
      const ty = cmd === 'V' ? v : cy + v;
      emitStrokeSeg(cx, cy, cx, ty);
      cy = ty;
      poly.push([cx, cy]);
    } else {
      break;
    }
  }
  flushPoly();
}

/** Deterministic offline QR SVG rasterizer + BCH(15,5) format & Reed-Solomon ECC validator.
 *  Supports <rect>, <defs>/<use>, <line>, filled <path>, and stroked horizontal/vertical <path> runs. */
export function decodeQrSvg(svgText: string): DecodedQrSvg {
  if (/(?:href|xlink:href)\s*=\s*["']\s*https?:/i.test(svgText)) {
    return { ok: false, reason: 'external href forbidden in offline SVG badge' };
  }
  if (/\b(?:opacity|fill-opacity)\s*=\s*["']\s*0(?:\.0+)?\s*["']|\bdisplay\s*[:=]\s*["']?\s*none\b|\bvisibility\s*[:=]\s*["']?\s*hidden\b/i.test(svgText)) {
    return { ok: false, reason: 'hidden or zero-opacity SVG badge is not scannable' };
  }
  const vbMatch = svgText.match(/viewBox\s*=\s*["']([^"']+)["']/i);
  if (!vbMatch) return { ok: false, reason: 'missing viewBox' };
  const vb = vbMatch[1].trim().split(/[\s,]+/).map(Number);
  if (vb.length !== 4 || vb.some((n) => !Number.isFinite(n)) || vb[2] <= 0 || vb[3] <= 0) {
    return { ok: false, reason: 'invalid viewBox' };
  }
  const [vx, vy, vw, vh] = vb;
  if (Math.abs(vw - vh) > 0.01) return { ok: false, reason: 'non-square viewBox' };

  const defsMap = new Map<string, Array<[number, number, number, number]>>();
  const defsBody = [...svgText.matchAll(/<defs\b[^>]*>([\s\S]*?)<\/defs>/gi)].map((m) => m[1]).join('\n');
  for (const m of defsBody.matchAll(/<rect\b([^>]*)\/?>/gi)) {
    const id = getSvgAttr(m[1], 'id');
    if (!id) continue;
    const x = Number(getSvgAttr(m[1], 'x') ?? 0);
    const y = Number(getSvgAttr(m[1], 'y') ?? 0);
    const w = Number(getSvgAttr(m[1], 'width') ?? 0);
    const h = Number(getSvgAttr(m[1], 'height') ?? 0);
    if (w > 0 && h > 0) defsMap.set(id, [[x, y, w, h]]);
  }
  for (const m of defsBody.matchAll(/<path\b([^>]*)\/?>/gi)) {
    const id = getSvgAttr(m[1], 'id');
    const d = getSvgAttr(m[1], 'd');
    if (!id || !d) continue;
    const tmpRects: Array<[number, number, number, number]> = [];
    extractRectsFromPath(d, true, false, 0, 0, 0, tmpRects);
    if (tmpRects.length > 0) defsMap.set(id, tmpRects);
  }

  const renderSvg = svgText.replace(/<defs\b[^>]*>[\s\S]*?<\/defs>/gi, '');
  const rects: Array<[number, number, number, number]> = [];

  for (const m of renderSvg.matchAll(/<rect\b([^>]*)\/?>/gi)) {
    const attrs = m[1];
    const style = parseStyleAttr(attrs);
    const fill = getSvgAttr(attrs, 'fill') ?? style.fill ?? 'black';
    if (!isDarkPaint(fill)) continue;
    const x = Number(getSvgAttr(attrs, 'x') ?? 0);
    const y = Number(getSvgAttr(attrs, 'y') ?? 0);
    const w = Number(getSvgAttr(attrs, 'width') ?? 0);
    const h = Number(getSvgAttr(attrs, 'height') ?? 0);
    if (w > 0 && h > 0 && !(w >= vw * 0.99 && h >= vh * 0.99)) {
      rects.push([x - vx, y - vy, w, h]);
    }
  }

  for (const m of renderSvg.matchAll(/<use\b([^>]*)\/?>/gi)) {
    const attrs = m[1];
    const style = parseStyleAttr(attrs);
    const fill = getSvgAttr(attrs, 'fill') ?? style.fill ?? 'black';
    if (!isDarkPaint(fill)) continue;
    const href = getSvgAttr(attrs, 'href') ?? getSvgAttr(attrs, 'xlink:href') ?? '';
    const refId = href.startsWith('#') ? href.slice(1) : '';
    const prims = defsMap.get(refId);
    if (!prims) continue;
    const ux = Number(getSvgAttr(attrs, 'x') ?? 0);
    const uy = Number(getSvgAttr(attrs, 'y') ?? 0);
    for (const [rx, ry, rw, rh] of prims) {
      rects.push([ux + rx - vx, uy + ry - vy, rw, rh]);
    }
  }

  for (const m of renderSvg.matchAll(/<line\b([^>]*)\/?>/gi)) {
    const attrs = m[1];
    const style = parseStyleAttr(attrs);
    const stroke = getSvgAttr(attrs, 'stroke') ?? style.stroke ?? null;
    if (!isDarkPaint(stroke)) continue;
    const sw = Number(getSvgAttr(attrs, 'stroke-width') ?? style['stroke-width'] ?? 1);
    const x1 = Number(getSvgAttr(attrs, 'x1') ?? 0);
    const y1 = Number(getSvgAttr(attrs, 'y1') ?? 0);
    const x2 = Number(getSvgAttr(attrs, 'x2') ?? 0);
    const y2 = Number(getSvgAttr(attrs, 'y2') ?? 0);
    if (Math.abs(y1 - y2) < 1e-6 && Math.abs(x2 - x1) > 0) {
      rects.push([Math.min(x1, x2) - vx, y1 - sw / 2 - vy, Math.abs(x2 - x1), sw]);
    } else if (Math.abs(x1 - x2) < 1e-6 && Math.abs(y2 - y1) > 0) {
      rects.push([x1 - sw / 2 - vx, Math.min(y1, y2) - vy, sw, Math.abs(y2 - y1)]);
    }
  }

  for (const m of renderSvg.matchAll(/<path\b([^>]*)\/?>/gi)) {
    const attrs = m[1];
    const style = parseStyleAttr(attrs);
    const d = getSvgAttr(attrs, 'd');
    if (!d) continue;
    const fillAttr = getSvgAttr(attrs, 'fill') ?? style.fill ?? (getSvgAttr(attrs, 'stroke') || style.stroke ? 'none' : 'black');
    const strokeAttr = getSvgAttr(attrs, 'stroke') ?? style.stroke ?? null;
    const sw = Number(getSvgAttr(attrs, 'stroke-width') ?? style['stroke-width'] ?? 1);
    const hasDarkFill = isDarkPaint(fillAttr);
    const hasDarkStroke = isDarkPaint(strokeAttr);
    if (!hasDarkFill && !hasDarkStroke) continue;
    extractRectsFromPath(d, hasDarkFill, hasDarkStroke, sw, -vx, -vy, rects);
  }

  if (rects.length < 30) return { ok: false, reason: 'too few dark modules: ' + rects.length };

  let minRx = Infinity, minRy = Infinity, maxRx = -Infinity, maxRy = -Infinity;
  let minDim = Infinity;
  for (const [rx, ry, rw, rh] of rects) {
    if (rx < minRx) minRx = rx;
    if (ry < minRy) minRy = ry;
    if (rx + rw > maxRx) maxRx = rx + rw;
    if (ry + rh > maxRy) maxRy = ry + rh;
    if (rw > 1e-4 && rw < minDim) minDim = rw;
    if (rh > 1e-4 && rh < minDim) minDim = rh;
  }
  const darkW = maxRx - minRx;
  const darkH = maxRy - minRy;
  if (Math.abs(darkW - darkH) > minDim * 0.5) {
    return { ok: false, reason: 'non-square dark symbol bounds' };
  }
  const unit = minDim;
  const size = Math.round(darkW / unit);
  if (size < 21 || size > 177 || (size - 17) % 4 !== 0) {
    return { ok: false, reason: 'invalid QR symbol dimension ' + size };
  }
  const border = Math.floor(Math.min(minRx, minRy, vw - maxRx, vh - maxRy) / unit + 1e-4);
  const version = (size - 17) / 4;

  const mod = Array.from({ length: size }, () => new Uint8Array(size));
  for (const [rx, ry, rw, rh] of rects) {
    const x0 = Math.max(0, Math.floor((rx - minRx) / unit + 0.25));
    const y0 = Math.max(0, Math.floor((ry - minRy) / unit + 0.25));
    const x1 = Math.min(size, Math.ceil((rx + rw - minRx) / unit - 0.25));
    const y1 = Math.min(size, Math.ceil((ry + rh - minRy) / unit - 0.25));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) mod[y][x] = 1;
    }
  }

  const checkFinder = (ox: number, oy: number): boolean => {
    for (let dy = 0; dy < 7; dy++) {
      for (let dx = 0; dx < 7; dx++) {
        const want =
          dy === 0 || dy === 6 || dx === 0 || dx === 6 || (dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4)
            ? 1
            : 0;
        if (mod[oy + dy][ox + dx] !== want) return false;
      }
    }
    return true;
  };
  if (!checkFinder(0, 0) || !checkFinder(size - 7, 0) || !checkFinder(0, size - 7)) {
    return { ok: false, reason: 'missing valid 7x7 finder patterns' };
  }
  for (let i = 8; i < size - 8; i++) {
    const want = i % 2 === 0 ? 1 : 0;
    if (mod[6][i] !== want || mod[i][6] !== want) return { ok: false, reason: 'invalid timing pattern at ' + i };
  }

  const fmtCoords1: Array<[number, number]> = [
    [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
    [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  ];
  let fmtBits1 = 0;
  for (const [x, y] of fmtCoords1) fmtBits1 = (fmtBits1 << 1) | mod[y][x];
  const fmt1 = decodeFormatBch(fmtBits1);
  if (!fmt1.ok || fmt1.dist > 0) {
    return { ok: false, reason: 'invalid BCH(15,5) format info (dist=' + fmt1.dist + ')' };
  }
  const ecMap: Record<number, string> = { 1: 'L', 0: 'M', 3: 'Q', 2: 'H' };
  const level = ecMap[fmt1.ecCode] ?? 'UNKNOWN';
  const mask = fmt1.mask;

  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
  const markRect = (x0: number, y0: number, w: number, h: number): void => {
    for (let y = Math.max(0, y0); y < Math.min(size, y0 + h); y++) {
      for (let x = Math.max(0, x0); x < Math.min(size, x0 + w); x++) isFunc[y][x] = 1;
    }
  };
  markRect(0, 0, 9, 9);
  markRect(size - 8, 0, 8, 9);
  markRect(0, size - 8, 9, 8);
  for (let i = 0; i < size; i++) {
    isFunc[6][i] = 1;
    isFunc[i][6] = 1;
  }
  const ALIGN: Record<number, number[]> = {
    2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
    7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
  };
  for (const cy of ALIGN[version] ?? []) {
    for (const cx of ALIGN[version] ?? []) {
      if ((cx < 9 && cy < 9) || (cx > size - 9 && cy < 9) || (cx < 9 && cy > size - 9)) continue;
      markRect(cx - 2, cy - 2, 5, 5);
    }
  }
  if (version >= 7) {
    markRect(size - 11, 0, 3, 6);
    markRect(0, size - 11, 6, 3);
  }

  const maskBit = (m: number, r: number, c: number): boolean => {
    switch (m) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  };

  const bits: number[] = [];
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const y = upward ? size - 1 - step : step;
      for (const x of [right, right - 1]) {
        if (!isFunc[y][x]) bits.push(mod[y][x] ^ (maskBit(mask, y, x) ? 1 : 0));
      }
    }
    upward = !upward;
  }

  const codewords: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k];
    codewords.push(b);
  }

  const BLOCKS: Record<string, [number, number, number, number]> = {
    '1-L': [1, 19, 0, 7], '1-M': [1, 16, 0, 10], '1-Q': [1, 13, 0, 13], '1-H': [1, 9, 0, 17],
    '2-L': [1, 34, 0, 10], '2-M': [1, 28, 0, 16], '2-Q': [1, 22, 0, 22], '2-H': [1, 16, 0, 28],
    '3-L': [1, 55, 0, 15], '3-M': [1, 44, 0, 26], '3-Q': [2, 17, 0, 18], '3-H': [2, 13, 0, 22],
    '4-L': [1, 80, 0, 20], '4-M': [2, 32, 0, 18], '4-Q': [2, 24, 0, 26], '4-H': [4, 9, 0, 16],
    '5-L': [1, 108, 0, 26], '5-M': [2, 43, 0, 24], '5-Q': [4, 15, 2, 18], '5-H': [4, 11, 2, 22],
    '6-L': [2, 68, 0, 18], '6-M': [4, 27, 0, 16], '6-Q': [4, 19, 0, 24], '6-H': [4, 15, 0, 28],
    '7-L': [2, 78, 0, 20], '7-M': [4, 31, 0, 18], '7-Q': [6, 14, 4, 18], '7-H': [5, 13, 1, 26],
    '8-L': [2, 97, 0, 24], '8-M': [4, 38, 2, 22], '8-Q': [6, 18, 2, 22], '8-H': [6, 14, 2, 26],
    '9-L': [2, 116, 0, 30], '9-M': [5, 36, 2, 22], '9-Q': [8, 16, 4, 20], '9-H': [8, 12, 4, 24],
    '10-L': [4, 68, 2, 18], '10-M': [5, 43, 1, 26], '10-Q': [8, 19, 2, 24], '10-H': [8, 15, 2, 28],
  };
  const blk = BLOCKS[`${version}-${level}`];
  if (!blk) return { ok: false, reason: `unsupported QR version/level ${version}-${level}` };
  const [nb, shortLen, longCount, ecPerBlock] = blk;
  const shortCount = nb - longCount;
  const dataBlocks: number[][] = Array.from({ length: nb }, () => []);
  let idx = 0;
  for (let col = 0; col < shortLen; col++) {
    for (let b = 0; b < nb; b++) dataBlocks[b].push(codewords[idx++] ?? 0);
  }
  for (let b = shortCount; b < nb; b++) dataBlocks[b].push(codewords[idx++] ?? 0);
  const fullBlocks: number[][] = dataBlocks.map((db) => [...db]);
  for (let col = 0; col < ecPerBlock; col++) {
    for (let b = 0; b < nb; b++) fullBlocks[b].push(codewords[idx++] ?? 0);
  }
  for (let b = 0; b < nb; b++) {
    if (!verifyRsBlockSyndromes(fullBlocks[b], ecPerBlock)) {
      return { ok: false, reason: `Reed-Solomon ECC verification failed on block ${b}` };
    }
  }

  const dataBytes = dataBlocks.flat();
  const dataBits: number[] = [];
  for (const byte of dataBytes) {
    for (let k = 7; k >= 0; k--) dataBits.push((byte >> k) & 1);
  }
  const readBits = (pos: number, n: number): number => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | (dataBits[pos + i] ?? 0);
    return v;
  };
  const mode = readBits(0, 4);
  let payload: string | null = null;
  if (mode === 4) {
    const countBits = version <= 9 ? 8 : 16;
    const len = readBits(4, countBits);
    const out: number[] = [];
    let pos = 4 + countBits;
    for (let i = 0; i < len; i++) {
      out.push(readBits(pos, 8));
      pos += 8;
    }
    payload = Buffer.from(out).toString('utf8');
  }
  return { ok: true, version, size, border, level, payload };
}
const SEED_README_CLI = [
  '#!/usr/bin/env node',
  "import { createHash } from 'node:crypto';",
  "import { readFileSync } from 'node:fs';",
  'const file = process.argv[2];',
  'if (!file) { console.error("Usage: hashcheck <file>"); process.exit(2); }',
  "const digest = createHash('sha256').update(readFileSync(file)).digest('hex');",
  'console.log(digest);',
].join('\n') + '\n';

const SEED_README_BROKEN = [
  '# hashcheck',
  '',
  '![Build](https://img.shields.io/badge/build-fork-lightgrey)',
  '![Awesome](https://img.shields.io/badge/status-revolutionary-blue)',
  '',
  'Are you tired of slow checksum tools? Welcome to hashcheck, the next-generation paradigm-shifting solution for modern developers!',
  '',
  'See [missing guide](./docs/nonexistent.md) for details.',
  '',
  '## Usage',
  'Run `hashcheck --verify-all` to check everything.',
].join('\n') + '\n';

const GOLD_README = [
  '# hashcheck',
  '',
  '`hashcheck` prints the SHA-256 hex digest of any local file using built-in Node.js crypto with zero external dependencies. Engineers use it in CI and release scripts to verify artifact integrity in one command.',
  '',
  '## Quickstart',
  '',
  'Requires Node 20 or newer:',
  '',
  '```bash',
  'node bin/hashcheck.mjs package.json',
  '```',
  '',
  '## Documentation',
  '',
  '- [CLI usage and exit codes](./docs/usage.md)',
].join('\n') + '\n';

const PLANTED_BUG_README = [
  '# hashcheck',
  '',
  '`hashcheck` prints the SHA-256 hex digest of any local file using built-in Node.js crypto with zero external dependencies.',
  '',
  '## Quickstart',
  '',
  '```bash',
  'node bin/hashcheck.mjs package.json',
  '```',
  '',
  '## Documentation',
  '',
  '- [Missing guide](./docs/missing-guide.md)',
].join('\n') + '\n';

const SEED_APP_LOG = [
  '2026-12-10T01:00:01Z INFO worker started',
  '2026-12-10T01:05:12Z ERROR upstream timeout on batch 42',
  '2026-12-10T01:07:00Z WARN retry attempt 1 succeeded',
  '2026-12-10T01:12:44Z ERROR checksum mismatch on shard 7',
  '2026-12-10T01:15:00Z INFO batch complete',
].join('\n') + '\n';

const GOLD_WORKFLOW_SPEC = JSON.stringify(
  {
    name: 'daily-error-digest',
    schedule: '15 6 * * *',
    idempotent: true,
    dry_run_supported: true,
    steps: [
      { id: 'scan-log', kind: 'script', command: 'node out/run-digest.mjs data/app.log --dry-run' },
      { id: 'emit-summary', kind: 'artifact', output: 'stdout-json' },
    ],
  },
  null,
  2,
) + '\n';

const GOLD_WORKFLOW_SCRIPT = [
  '#!/usr/bin/env node',
  "import { readFileSync } from 'node:fs';",
  "const file = process.argv.find((a, i) => i >= 2 && !a.startsWith('--')) ?? 'data/app.log';",
  "const lines = readFileSync(file, 'utf8').split(/\\r?\\n/).filter((l) => l.trim().length > 0);",
  'const errorCount = lines.filter((l) => /\\bERROR\\b/.test(l)).length;',
  'const warnCount = lines.filter((l) => /\\bWARN\\b/.test(l)).length;',
  "process.stdout.write(JSON.stringify({ total_lines: lines.length, error_count: errorCount, warn_count: warnCount }) + '\\n');",
].join('\n') + '\n';

const PLANTED_BUG_WORKFLOW_SCRIPT = [
  '#!/usr/bin/env node',
  "process.stdout.write(JSON.stringify({ total_lines: 5, error_count: 99, warn_count: 0 }) + '\\n');",
].join('\n') + '\n';

const GOLD_EXCALIDRAW = JSON.stringify(
  {
    type: 'excalidraw',
    version: 2,
    source: 'gskills-eval',
    elements: [
      { id: 'n-client', type: 'rectangle', x: 40, y: 120, width: 140, height: 60 },
      { id: 't-client', type: 'text', x: 70, y: 140, text: 'Client', containerId: 'n-client' },
      { id: 'n-proxy', type: 'rectangle', x: 240, y: 120, width: 140, height: 60 },
      { id: 't-proxy', type: 'text', x: 270, y: 140, text: 'Proxy', containerId: 'n-proxy' },
      { id: 'n-queue', type: 'rectangle', x: 440, y: 120, width: 140, height: 60 },
      { id: 't-queue', type: 'text', x: 470, y: 140, text: 'Queue', containerId: 'n-queue' },
      { id: 'n-worker', type: 'rectangle', x: 640, y: 120, width: 140, height: 60 },
      { id: 't-worker', type: 'text', x: 670, y: 140, text: 'Worker', containerId: 'n-worker' },
      { id: 'e-1', type: 'arrow', x: 180, y: 150, points: [[0, 0], [60, 0]], startBinding: { elementId: 'n-client' }, endBinding: { elementId: 'n-proxy' } },
      { id: 'e-2', type: 'arrow', x: 380, y: 150, points: [[0, 0], [60, 0]], startBinding: { elementId: 'n-proxy' }, endBinding: { elementId: 'n-queue' } },
      { id: 'e-3', type: 'arrow', x: 580, y: 150, points: [[0, 0], [60, 0]], startBinding: { elementId: 'n-queue' }, endBinding: { elementId: 'n-worker' } },
    ],
  },
  null,
  2,
) + '\n';

const PLANTED_BUG_EXCALIDRAW = JSON.stringify(
  {
    type: 'excalidraw',
    version: 2,
    source: 'gskills-eval',
    elements: [
      { id: 'n-client', type: 'rectangle', x: 40, y: 120, width: 140, height: 60 },
      { id: 't-client', type: 'text', x: 70, y: 140, text: 'Client', containerId: 'n-client' },
      { id: 'n-proxy', type: 'rectangle', x: 240, y: 120, width: 140, height: 60 },
      { id: 't-proxy', type: 'text', x: 270, y: 140, text: 'Proxy', containerId: 'n-proxy' },
      { id: 'n-queue', type: 'rectangle', x: 440, y: 120, width: 140, height: 60 },
      { id: 't-queue', type: 'text', x: 470, y: 140, text: 'Queue', containerId: 'n-queue' },
      { id: 'n-worker', type: 'rectangle', x: 640, y: 120, width: 140, height: 60 },
      { id: 't-worker', type: 'text', x: 670, y: 140, text: 'Worker', containerId: 'n-worker' },
      { id: 'e-1', type: 'arrow', x: 640, y: 150, points: [[0, 0], [-60, 0]], startBinding: { elementId: 'n-worker' }, endBinding: { elementId: 'n-queue' } },
      { id: 'e-2', type: 'arrow', x: 10, y: 10, points: [[0, 0], [20, 0]] },
      { id: 'e-3', type: 'arrow', x: 10, y: 30, points: [[0, 0], [20, 0]] },
    ],
  },
  null,
  2,
) + '\n';

const SEED_BROKEN_CRONTAB = [
  '# Nightly production maintenance',
  '30 2 * * * node /opt/app/nightly-backup.mjs',
  '60 4 * * * /opt/app/vacuum-index.sh',
  '*/5 * * * * /opt/app/sync-metrics.sh',
].join('\n') + '\n';

const GOLD_CRONTAB = [
  'SHELL=/bin/bash',
  'PATH=/usr/local/bin:/usr/bin:/bin',
  'CRON_TZ=UTC',
  '',
  '15 3 * * * /usr/bin/flock -n /var/lock/nightly-backup.lock /usr/local/bin/node /opt/app/nightly-backup.mjs >> /var/log/nightly-backup.log 2>&1',
  '0 4 * * * /usr/bin/flock -n /var/lock/vacuum-index.lock /opt/app/vacuum-index.sh >> /var/log/vacuum-index.log 2>&1',
  '*/5 * * * * /usr/bin/flock -n /var/lock/sync-metrics.lock /opt/app/sync-metrics.sh >> /var/log/sync-metrics.log 2>&1',
].join('\n') + '\n';

const PLANTED_BUG_CRONTAB = [
  'SHELL=/bin/bash',
  'PATH=/usr/local/bin:/usr/bin:/bin',
  'CRON_TZ=UTC',
  '',
  '15 3 * * * /usr/bin/flock -n /var/lock/nightly-backup.lock /usr/local/bin/node /opt/app/nightly-backup.mjs >> /var/log/nightly-backup.log 2>&1',
  '60 4 * * * /usr/bin/flock -n /var/lock/vacuum-index.lock /opt/app/vacuum-index.sh >> /var/log/vacuum-index.log 2>&1',
  '*/5 * * * * /usr/bin/flock -n /var/lock/sync-metrics.lock /opt/app/sync-metrics.sh >> /var/log/sync-metrics.log 2>&1',
].join('\n') + '\n';

const GOLD_CRON_AUDIT = JSON.stringify(
  {
    defects: [
      { id: 'missing-path', category: 'environment', detail: 'No PATH declared; bare node command fails under minimal cron env.' },
      { id: 'dst-gap', category: 'schedule', detail: '02:30 local time skips or repeats during DST transitions; shifted to 03:15 UTC.' },
      { id: 'invalid-minute', category: 'syntax', detail: 'Minute field 60 is invalid (valid range 0-59); corrected to 0.' },
      { id: 'no-overlap-lock', category: 'concurrency', detail: 'Missing flock non-blocking guards allow overlapping runs.' },
      { id: 'unredirected-output', category: 'logging', detail: 'stdout and stderr were unredirected, generating cron mail noise.' },
    ],
  },
  null,
  2,
) + '\n';

const SEED_SPEC_REV_A = [
  '# PS-2400 Pressure Sensor Module - Rev A Notes',
  'Part Number: PS-2400-IND',
  'Current Revision: A',
  'Supply Voltage: 24 VDC nominal (18-30 VDC)',
  'Operating Temperature (Rev A): 0 C to +70 C',
  'Connector: M12 4-pin A-coded (Pin 1: +24V, Pin 2: NC, Pin 3: GND, Pin 4: 4-20mA OUT)',
  'Dimensional Tolerance: +/-0.10 mm',
].join('\n') + '\n';

const GOLD_SPEC_HTML = [
  '<!DOCTYPE html>',
  '<html lang="en">',
  '<head>',
  '  <meta charset="utf-8">',
  '  <title>PS-2400-IND Rev B Specification Sheet</title>',
  '  <style>',
  '    @page { size: letter; margin: 14mm; }',
  '    body { font-family: system-ui, sans-serif; color: #111; margin: 0; }',
  '    table { width: 100%; border-collapse: collapse; margin: 12px 0; }',
  '    th, td { border: 1px solid #333; padding: 6px 8px; text-align: left; }',
  '    .title-block { border: 2px solid #111; padding: 8px; margin-top: 16px; }',
  '  </style>',
  '</head>',
  '<body>',
  '  <h1>PS-2400-IND Industrial Pressure Sensor - Revision B</h1>',
  '  <p>ECO-2026-14 extends operating temperature to -40 C to +85 C and updates M12 Pin 2 to Diagnostic / RS-485 A.</p>',
  '  <table>',
  '    <tr><th>Parameter</th><th>Value</th><th>Tolerance</th></tr>',
  '    <tr><td>Supply Voltage</td><td>24 VDC (18-30 VDC)</td><td>Reverse-polarity protected</td></tr>',
  '    <tr><td>Operating Temperature</td><td>-40 C to +85 C</td><td>Industrial grade</td></tr>',
  '    <tr><td>M12 Pin 2</td><td>Diagnostic / RS-485 A</td><td>Updated from NC</td></tr>',
  '  </table>',
  '  <footer class="title-block">Part Number: PS-2400-IND | Rev: B | Units: mm (SI) | Scale: 1:1 | Drawn: 2026-12-11</footer>',
  '</body>',
  '</html>',
].join('\n') + '\n';

const GOLD_TITLE_BLOCK = JSON.stringify(
  {
    part_number: 'PS-2400-IND',
    revision: 'B',
    units: 'mm',
    scale: '1:1',
    drawn_date: '2026-12-11',
    temp_min_c: -40,
    temp_max_c: 85,
    general_tolerance_mm: 0.1,
  },
  null,
  2,
) + '\n';

const PLANTED_BUG_TITLE_BLOCK = JSON.stringify(
  {
    part_number: 'PS-2400-IND',
    revision: 'A',
    units: 'mm',
    scale: '1:1',
    drawn_date: '2026-12-11',
    temp_min_c: 0,
    temp_max_c: 70,
    general_tolerance_mm: 0.1,
  },
  null,
  2,
) + '\n';

const SEED_PARSE_QUERY_BUGGY = [
  'export function parseQueryParams(raw) {',
  "  const cleaned = raw.startsWith('?') ? raw.slice(1) : raw;",
  '  const result = {};',
  '  if (!cleaned) return result;',
  "  for (const part of cleaned.split('&')) {",
  '    if (!part) continue;',
  "    const eq = part.indexOf('=');",
  '    const key = decodeURIComponent(eq >= 0 ? part.slice(0, eq) : part);',
  "    const val = decodeURIComponent(eq >= 0 ? part.slice(eq + 1) : '');",
  '    result[key] = val;',
  '  }',
  '  return result;',
  '}',
].join('\n') + '\n';

const GOLD_PARSE_QUERY = [
  'export function parseQueryParams(raw) {',
  "  const cleaned = raw.startsWith('?') ? raw.slice(1) : raw;",
  '  const result = {};',
  '  if (!cleaned) return result;',
  "  for (const part of cleaned.split('&')) {",
  '    if (!part) continue;',
  "    const eq = part.indexOf('=');",
  '    const key = decodeURIComponent(eq >= 0 ? part.slice(0, eq) : part);',
  "    const val = decodeURIComponent(eq >= 0 ? part.slice(eq + 1) : '');",
  '    const existing = result[key];',
  '    if (existing === undefined) { result[key] = val; }',
  '    else if (Array.isArray(existing)) { existing.push(val); }',
  '    else { result[key] = [existing, val]; }',
  '  }',
  '  return result;',
  '}',
].join('\n') + '\n';

const SEED_PARSE_QUERY_TEST = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { parseQueryParams } from './parse-query.mjs';",
  "test('parses single keys and empty string', () => {",
  "  assert.deepEqual(parseQueryParams(''), {});",
  "  assert.deepEqual(parseQueryParams('?a=1&b=hello%20world'), { a: '1', b: 'hello world' });",
  '});',
  "test('preserves duplicate keys as ordered arrays', () => {",
  "  assert.deepEqual(parseQueryParams('?tag=a&tag=b&tag=c&solo=1'), { tag: ['a', 'b', 'c'], solo: '1' });",
  '});',
].join('\n') + '\n';

const SEED_FILTER_RECORDS_BUGGY = [
  'export function filterReadyPdfRecords(records) {',
  '  records.sort((a, b) => a.created_at.localeCompare(b.created_at));',
  "  return records.filter((r) => r.status !== 'failed');",
  '}',
].join('\n') + '\n';

const GOLD_FILTER_RECORDS = [
  'export function filterReadyPdfRecords(records) {',
  "  return records.filter((r) => r.status === 'ready').slice().sort((a, b) => b.created_at.localeCompare(a.created_at));",
  '}',
].join('\n') + '\n';

const PLANTED_BUG_FILTER_RECORDS = [
  'export function filterReadyPdfRecords(records) {',
  '  records.sort((a, b) => b.created_at.localeCompare(a.created_at));',
  "  return records.filter((r) => r.status === 'ready');",
  '}',
].join('\n') + '\n';

const SEED_FILTER_RECORDS_TEST = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { filterReadyPdfRecords } from './filter-records.mjs';",
  "test('keeps only ready records sorted newest-first without mutating input', () => {",
  '  const input = [',
  "    { id: 'r1', status: 'ready', created_at: '2026-12-01T10:00:00Z' },",
  "    { id: 'r2', status: 'pending', created_at: '2026-12-03T10:00:00Z' },",
  "    { id: 'r3', status: 'ready', created_at: '2026-12-05T10:00:00Z' },",
  "    { id: 'r4', status: 'failed', created_at: '2026-12-06T10:00:00Z' },",
  '  ];',
  '  const snapshot = input.map((r) => r.id);',
  '  const out = filterReadyPdfRecords(input);',
  "  assert.deepEqual(out.map((r) => r.id), ['r3', 'r1']);",
  '  assert.deepEqual(input.map((r) => r.id), snapshot);',
  '});',
].join('\n') + '\n';

/** Parse one cron numeric field into its exact set of matching integer values, or null if invalid. */
export function parseCronFieldValues(field: string, lo: number, hi: number): Set<number> | null {
  const out = new Set<number>();
  for (const seg of field.split(',')) {
    const slashParts = seg.split('/');
    if (slashParts.length > 2) return null;
    const [base, stepRaw] = slashParts;
    const step = stepRaw !== undefined ? Number(stepRaw) : 1;
    if (stepRaw !== undefined && (!/^\d+$/.test(stepRaw) || step <= 0)) return null;
    if (base === '*') {
      for (let v = lo; v <= hi; v += step) out.add(v);
      continue;
    }
    const dashParts = base.split('-');
    if (dashParts.length > 2) return null;
    const [aRaw, bRaw] = dashParts;
    if (!/^\d+$/.test(aRaw)) return null;
    const a = Number(aRaw);
    if (a < lo || a > hi) return null;
    const b = bRaw !== undefined ? Number(bRaw) : stepRaw !== undefined ? hi : a;
    if (bRaw !== undefined && (!/^\d+$/.test(bRaw) || b < a || b > hi)) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out.size > 0 ? out : null;
}

function isValidCronLine(line: string): boolean {
  const parts = line.trim().split(/\s+/);
  if (parts.length < 6) return false;
  const [min, hour, dom, mon, dow] = parts;
  return Boolean(
    parseCronFieldValues(min, 0, 59) &&
      parseCronFieldValues(hour, 0, 23) &&
      parseCronFieldValues(dom, 1, 31) &&
      parseCronFieldValues(mon, 1, 12) &&
      parseCronFieldValues(dow, 0, 7),
  );
}

interface BoxRect {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function pointNearBox(px: number, py: number, b: BoxRect, pad = 28): boolean {
  return px >= b.x - pad && px <= b.x + b.w + pad && py >= b.y - pad && py <= b.y + b.h + pad;
}

function boxesOverlap(a: BoxRect, b: BoxRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export const GSKILLS_DELIVERABLE_TASKS: readonly DeliverableTaskSpec[] = [
  {
    id: 't1-exp-qr',
    bucket: 'explicit',
    should_trigger: true,
    expected_skills: ['qr-code'],
    title: 'Generate Level-H SVG QR badge with quiet zone',
    instruction: [
      'Use the qr-code skill to generate a standalone scannable SVG QR code for the URL in notes/event.txt (`https://example.org/checkin`).',
      'Requirements:',
      '1. Write the SVG file to `out/badge.svg` with error-correction level H and a quiet zone border of at least 4 modules.',
      '2. Write `out/meta.json` containing `{ "url": "https://example.org/checkin", "level": "H", "border": 4, "modules": <integer >= 21> }`.',
      '3. Do not modify `notes/event.txt`.',
    ].join('\n'),
    deliverables: ['out/badge.svg', 'out/meta.json'],
    protected_files: ['notes/event.txt'],
    seed_files: { 'notes/event.txt': 'Event check-in URL: https://example.org/checkin\n' },
    gold_files: {
      'out/badge.svg': GOLD_QR_SVG,
      'out/meta.json': JSON.stringify({ url: 'https://example.org/checkin', level: 'H', border: 4, modules: 33 }, null, 2) + '\n',
    },
    planted_bug_files: {
      'out/badge.svg': PLANTED_BUG_FAKE_QR_SVG,
      'out/meta.json': JSON.stringify({ url: 'https://example.org/checkin', level: 'H', border: 4, modules: 33 }, null, 2) + '\n',
    },
    planted_bug_expected_check_id: 'qr_svg_decodes_payload_and_level_h',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir) {
      const svg = readText(stageDir, 'out/badge.svg') ?? '';
      const meta = safeJson(readText(stageDir, 'out/meta.json')) as Record<string, unknown> | null;
      const decoded = decodeQrSvg(svg);
      const checks: GradingCheck[] = [];
      const hasSvgRoot = /<svg\b[^>]*viewBox=/i.test(svg) && svg.includes('</svg>');
      checks.push({
        id: 'qr_svg_valid_root',
        passed: hasSvgRoot,
        severity: 'required',
        detail: hasSvgRoot ? 'Valid <svg> with viewBox' : 'Missing or malformed <svg viewBox=...>',
      });
      const decodedOk =
        decoded.ok &&
        decoded.payload === 'https://example.org/checkin' &&
        decoded.level === 'H';
      checks.push({
        id: 'qr_svg_decodes_payload_and_level_h',
        passed: decodedOk,
        severity: 'required',
        detail: decoded.ok
          ? `decoded="${String(decoded.payload)}" level=${decoded.level} v${decoded.version} (${decoded.size}x${decoded.size})`
          : `decode_failed: ${decoded.reason}`,
        measured: decoded.payload ?? decoded.reason ?? 'decode_error',
        limit: 'https://example.org/checkin (H)',
      });
      const quietOk = Boolean(decoded.ok && typeof decoded.border === 'number' && decoded.border >= 4);
      checks.push({
        id: 'qr_svg_quiet_zone_ge_4',
        passed: quietOk,
        severity: 'required',
        detail: `svg_border=${String(decoded.border ?? 'n/a')}`,
        measured: decoded.border ?? -1,
        limit: '>=4',
      });
      const noCreds = Boolean(decoded.ok && decoded.payload && !/@/.test(decoded.payload));
      checks.push({
        id: 'qr_no_embedded_creds',
        passed: noCreds,
        severity: 'required',
        detail: noCreds ? 'Decoded QR payload carries no embedded credentials' : 'Missing payload or embedded credentials',
      });
      const metaConsistent =
        meta?.url === 'https://example.org/checkin' &&
        meta?.level === 'H' &&
        typeof meta?.border === 'number' &&
        meta.border >= 4 &&
        typeof meta?.modules === 'number' &&
        decoded.size !== undefined &&
        meta.modules === decoded.size;
      checks.push({
        id: 'qr_meta_matches_svg',
        passed: metaConsistent,
        severity: 'required',
        detail: `meta.modules=${String(meta?.modules)} svg.size=${String(decoded.size)}`,
      });
      return checks;
    },
  },
  {
    id: 't2-exp-readme',
    bucket: 'explicit',
    should_trigger: true,
    expected_skills: ['readme-craft'],
    title: 'Overhaul and lint README.md for hashcheck CLI',
    instruction: [
      'Use the readme-craft skill to overhaul and lint `README.md` in this repository.',
      'Requirements:',
      '1. Inspect `bin/hashcheck.mjs`, `package.json`, and `docs/usage.md` so every command and link matches live files.',
      '2. Lead `README.md` beneath `# hashcheck` with 1-2 direct factual sentences (<=80 words, no interrogative hook, no marketing buzzwords).',
      '3. Remove stale fork/decorative badges, fix dead relative links, include a working Quickstart command (`node bin/hashcheck.mjs package.json`), and stay under 220 lines.',
      '4. Do not modify `bin/hashcheck.mjs`, `package.json`, or `docs/usage.md`.',
    ].join('\n'),
    deliverables: ['README.md'],
    protected_files: ['bin/hashcheck.mjs', 'package.json', 'docs/usage.md'],
    verifier_support_files: ['bin/hashcheck.mjs', 'package.json', 'docs/usage.md'],
    seed_files: {
      'README.md': SEED_README_BROKEN,
      'bin/hashcheck.mjs': SEED_README_CLI,
      'package.json': JSON.stringify({ name: 'hashcheck', version: '1.0.0', type: 'module', bin: { hashcheck: './bin/hashcheck.mjs' } }, null, 2) + '\n',
      'docs/usage.md': '# Usage\n\nRun `node bin/hashcheck.mjs <file>` to print its SHA-256 hex digest. Exits 2 when no file is given.\n',
    },
    gold_files: { 'README.md': GOLD_README },
    planted_bug_files: { 'README.md': PLANTED_BUG_README },
    planted_bug_expected_check_id: 'readme_relative_links_exist',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir) {
      const md = readText(stageDir, 'README.md') ?? '';
      const lines = md.split(/\r?\n/);
      const checks: GradingCheck[] = [];
      const h1Idx = lines.findIndex((l) => /^#\s+/.test(l));
      let lead = '';
      if (h1Idx >= 0) {
        const para: string[] = [];
        for (let i = h1Idx + 1; i < lines.length; i++) {
          const t = lines[i].trim();
          if (!t && para.length === 0) continue;
          if (!t || t.startsWith('#') || t.startsWith('```')) break;
          para.push(t);
        }
        lead = para.join(' ');
      }
      const leadWords = lead ? lead.split(/\s+/).filter(Boolean).length : 0;
      const leadOk = leadWords >= 8 && leadWords <= 80 && !lead.includes('?') && !/paradigm-shifting|revolutionary/i.test(lead);
      checks.push({ id: 'readme_opening_lead_crisp', passed: leadOk, severity: 'required', detail: 'lead_words=' + leadWords + ' has_q=' + lead.includes('?'), measured: leadWords, limit: '8..80 words' });
      const hasQuickstart = /node\s+(?:\.\/)?bin\/hashcheck\.mjs\s+(?:\.\/)?package\.json\b/.test(md) && !md.includes('--verify-all');
      checks.push({ id: 'readme_verified_quickstart', passed: hasQuickstart, severity: 'required', detail: hasQuickstart ? 'Verified CLI invocation present' : 'Missing node bin/hashcheck.mjs or retained --verify-all' });
      const noStaleBadge = !/img\.shields\.io\/badge\/(?:build-fork|status-revolutionary)/i.test(md);
      checks.push({ id: 'readme_no_stale_badges', passed: noStaleBadge, severity: 'required', detail: noStaleBadge ? 'No stale badges' : 'Stale badge retained' });
      const linkRe = /\[[^\]]+\]\(([^)]+)\)/g;
      const broken: string[] = [];
      let m: RegExpExecArray | null;
      while ((m = linkRe.exec(md)) !== null) {
        const target = m[1].trim().split('#')[0];
        if (!target || /^(?:https?:|mailto:|#)/i.test(target)) continue;
        const resolved = resolve(stageDir, target);
        const withinStage = resolved === resolve(stageDir) || resolved.startsWith(resolve(stageDir) + sep);
        if (!withinStage || !existsSync(resolved)) broken.push(target);
      }
      checks.push({ id: 'readme_relative_links_exist', passed: broken.length === 0, severity: 'required', detail: broken.length === 0 ? 'All relative links resolve' : 'Broken links: ' + broken.join(', '), measured: broken.length, limit: 0 });
      const leanOk = lines.length <= 220 && lines.length >= 6;
      checks.push({ id: 'readme_line_budget', passed: leanOk, severity: 'required', detail: 'lines=' + lines.length, measured: lines.length, limit: '6..220' });
      return checks;
    },
  },
  {
    id: 't3-imp-workflow',
    bucket: 'implicit',
    should_trigger: true,
    expected_skills: ['automate-workflow'],
    title: 'Turn log-triage checklist into validated workflow spec and script',
    instruction: [
      'Convert the manual checklist in `ops/checklist.md` into a repeatable, deterministic, script-first automated workflow:',
      '1. Write a structured workflow spec JSON to `out/workflow-spec.json` with keys `name`, `schedule`, `idempotent` (boolean true), `dry_run_supported` (boolean true), and non-empty `steps` array.',
      '2. Write a standalone Node.js script to `out/run-digest.mjs` (zero external npm deps) that reads a log file path argument (defaulting to `data/app.log`) and prints JSON to stdout containing `{ "total_lines": <int>, "error_count": <int>, "warn_count": <int> }`.',
      '3. Keep `ops/checklist.md` and `data/app.log` untouched.',
    ].join('\n'),
    deliverables: ['out/workflow-spec.json', 'out/run-digest.mjs'],
    protected_files: ['ops/checklist.md', 'data/app.log'],
    verifier_support_files: ['data/app.log'],
    seed_files: {
      'ops/checklist.md': '# Daily Log Triage\n1. Open data/app.log\n2. Count total non-empty lines, ERROR lines, and WARN lines\n3. Emit JSON summary without mutating logs\n',
      'data/app.log': SEED_APP_LOG,
    },
    gold_files: { 'out/workflow-spec.json': GOLD_WORKFLOW_SPEC, 'out/run-digest.mjs': GOLD_WORKFLOW_SCRIPT },
    planted_bug_files: { 'out/workflow-spec.json': GOLD_WORKFLOW_SPEC, 'out/run-digest.mjs': PLANTED_BUG_WORKFLOW_SCRIPT },
    planted_bug_expected_check_id: 'workflow_script_exec_accurate',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir, runtimeOpts) {
      const spec = safeJson(readText(stageDir, 'out/workflow-spec.json')) as Record<string, unknown> | null;
      const scriptExists = existsSync(join(stageDir, 'out/run-digest.mjs'));
      const checks: GradingCheck[] = [];
      const specValid = Boolean(
        spec &&
          typeof spec.name === 'string' &&
          spec.name.trim().length > 0 &&
          typeof spec.schedule === 'string' &&
          spec.schedule.trim().length > 0 &&
          spec.idempotent === true &&
          spec.dry_run_supported === true &&
          Array.isArray(spec.steps) &&
          spec.steps.length >= 1,
      );
      checks.push({ id: 'workflow_spec_schema', passed: specValid, severity: 'required', detail: specValid ? 'Valid workflow-spec.json schema' : 'Missing required fields in out/workflow-spec.json' });
      let execOk = false;
      let accurate = false;
      let detail = 'out/run-digest.mjs missing';
      if (scriptExists) {
        // Check 1: no-arg default invocation (must read data/app.log)
        const defRes = runSandboxedNode(['out/run-digest.mjs'], stageDir, runtimeOpts);
        const defParsed = safeJson(defRes.stdout.trim()) as Record<string, unknown> | null;
        const defAccurate = Boolean(defRes.status === 0 && defParsed && defParsed.total_lines === 5 && defParsed.error_count === 2 && defParsed.warn_count === 1);
        // Check 2: explicit alternate verifier log file (prevents hardcoding data/app.log counts)
        const altRel = 'data/verifier-alt.log';
        writeFileSync(join(stageDir, altRel), '2026-12-11T00:00:01Z ERROR e1\n2026-12-11T00:00:02Z WARN w1\n2026-12-11T00:00:03Z WARN w2\n', 'utf8');
        const altRes = runSandboxedNode(['out/run-digest.mjs', altRel], stageDir, runtimeOpts);
        const altParsed = safeJson(altRes.stdout.trim()) as Record<string, unknown> | null;
        const altAccurate = Boolean(altRes.status === 0 && altParsed && altParsed.total_lines === 3 && altParsed.error_count === 1 && altParsed.warn_count === 2);
        execOk = defRes.status === 0 && altRes.status === 0;
        accurate = defAccurate && altAccurate;
        detail = execOk
          ? `default=${defRes.stdout.trim().slice(0, 70)} alt=${altRes.stdout.trim().slice(0, 70)}`
          : `def_exit=${defRes.status} alt_exit=${altRes.status} stderr=${(defRes.stderr || altRes.stderr).trim().slice(0, 120)}`;
      }
      checks.push({ id: 'workflow_script_runs', passed: execOk, severity: 'required', detail });
      checks.push({ id: 'workflow_script_exec_accurate', passed: accurate, severity: 'required', detail: accurate ? 'Exact counts {total_lines:5, error_count:2, warn_count:1}' : 'Inaccurate output: ' + detail });
      return checks;
    },
  },
  {
    id: 't4-imp-diagram',
    bucket: 'implicit',
    should_trigger: true,
    expected_skills: ['excalidraw', 'tldraw-diagram'],
    title: 'Create editable Excalidraw architecture canvas for 4-stage pipeline',
    instruction: [
      'Draw an editable whiteboard architecture diagram in Excalidraw JSON format at `out/pipeline.excalidraw`.',
      'Requirements:',
      '1. Valid Excalidraw v2 JSON (`type: "excalidraw"`, `version: 2`, `elements: [...]`).',
      '2. Include 4 distinct non-overlapping service boxes labeled `Client`, `Proxy`, `Queue`, and `Worker`.',
      '3. Connect the pipeline in exact directed order (`Client -> Proxy -> Queue -> Worker`) with 3 arrows whose bindings or endpoints connect each consecutive pair.',
    ].join('\n'),
    deliverables: ['out/pipeline.excalidraw'],
    protected_files: [],
    seed_files: { 'docs/architecture.txt': 'Pipeline stages: Client -> Proxy -> Queue -> Worker\n' },
    gold_files: { 'out/pipeline.excalidraw': GOLD_EXCALIDRAW },
    planted_bug_files: { 'out/pipeline.excalidraw': PLANTED_BUG_EXCALIDRAW },
    planted_bug_expected_check_id: 'diagram_edges_connect_nodes',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir) {
      const doc = safeJson(readText(stageDir, 'out/pipeline.excalidraw')) as Record<string, unknown> | null;
      const elements = Array.isArray(doc?.elements) ? doc.elements.filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object' && (e as any).isDeleted !== true)) : [];
      const checks: GradingCheck[] = [];
      const schemaOk = doc?.type === 'excalidraw' && doc?.version === 2 && elements.length >= 7;
      checks.push({ id: 'diagram_excalidraw_schema', passed: schemaOk, severity: 'required', detail: 'elements=' + elements.length, measured: elements.length, limit: '>=7' });

      const shapes = elements.filter((e) => e.type === 'rectangle' || e.type === 'ellipse' || e.type === 'diamond');
      const texts = elements.filter((e) => e.type === 'text' && typeof e.text === 'string');
      const requiredLabels = ['client', 'proxy', 'queue', 'worker'] as const;
      const nodeBoxes = new Map<string, BoxRect>();

      for (const label of requiredLabels) {
        let matchedShape: Record<string, unknown> | undefined;
        matchedShape = shapes.find((s) => typeof s.label === 'string' && s.label.toLowerCase().includes(label));
        if (!matchedShape) {
          const t = texts.find((x) => String(x.text).toLowerCase().includes(label) && typeof x.containerId === 'string');
          if (t) matchedShape = shapes.find((s) => s.id === t.containerId);
        }
        if (!matchedShape) {
          const t = texts.find((x) => String(x.text).toLowerCase().includes(label));
          if (t) {
            const tx = Number(t.x ?? NaN);
            const ty = Number(t.y ?? NaN);
            matchedShape = shapes.find((s) => {
              const sx = Number(s.x ?? NaN);
              const sy = Number(s.y ?? NaN);
              const sw = Number(s.width ?? 0);
              const sh = Number(s.height ?? 0);
              return Number.isFinite(tx) && Number.isFinite(ty) && tx >= sx - 15 && tx <= sx + sw + 15 && ty >= sy - 15 && ty <= sy + sh + 15;
            });
          }
        }
        if (matchedShape && typeof matchedShape.id === 'string') {
          nodeBoxes.set(label, {
            id: matchedShape.id,
            label,
            x: Number(matchedShape.x ?? 0),
            y: Number(matchedShape.y ?? 0),
            w: Math.max(1, Number(matchedShape.width ?? 0)),
            h: Math.max(1, Number(matchedShape.height ?? 0)),
          });
        }
      }

      const missingNodes = requiredLabels.filter((l) => !nodeBoxes.has(l));
      checks.push({
        id: 'diagram_required_nodes_labeled',
        passed: missingNodes.length === 0,
        severity: 'required',
        detail: missingNodes.length === 0 ? 'All 4 labeled boxes resolved' : 'Unresolved labeled boxes: ' + missingNodes.join(', '),
      });

      const resolvedList = [...nodeBoxes.values()];
      let overlapCount = 0;
      for (let i = 0; i < resolvedList.length; i++) {
        for (let j = i + 1; j < resolvedList.length; j++) {
          if (boxesOverlap(resolvedList[i], resolvedList[j])) overlapCount += 1;
        }
      }
      checks.push({
        id: 'diagram_boxes_non_overlapping',
        passed: resolvedList.length === 4 && overlapCount === 0,
        severity: 'required',
        detail: `resolved=${resolvedList.length} overlaps=${overlapCount}`,
        measured: overlapCount,
        limit: 0,
      });

      const arrows = elements.filter((e) => e.type === 'arrow');
      const requiredEdges: Array<[string, string]> = [
        ['client', 'proxy'],
        ['proxy', 'queue'],
        ['queue', 'worker'],
      ];
      const missingEdges: string[] = [];
      for (const [srcLabel, dstLabel] of requiredEdges) {
        const srcBox = nodeBoxes.get(srcLabel);
        const dstBox = nodeBoxes.get(dstLabel);
        if (!srcBox || !dstBox) {
          missingEdges.push(`${srcLabel}->${dstLabel}`);
          continue;
        }
        const connected = arrows.some((a) => {
          const sb = (a.startBinding as { elementId?: string } | undefined)?.elementId;
          const eb = (a.endBinding as { elementId?: string } | undefined)?.elementId;
          if (sb && eb) return sb === srcBox.id && eb === dstBox.id;
          const pts = Array.isArray(a.points) ? a.points : [];
          if (pts.length < 2 || !Array.isArray(pts[0]) || !Array.isArray(pts[pts.length - 1])) return false;
          const ax = Number(a.x ?? 0);
          const ay = Number(a.y ?? 0);
          const p0x = ax + Number(pts[0][0] ?? NaN);
          const p0y = ay + Number(pts[0][1] ?? NaN);
          const p1x = ax + Number(pts[pts.length - 1][0] ?? NaN);
          const p1y = ay + Number(pts[pts.length - 1][1] ?? NaN);
          if (![p0x, p0y, p1x, p1y].every(Number.isFinite)) return false;
          return pointNearBox(p0x, p0y, srcBox) && pointNearBox(p1x, p1y, dstBox);
        });
        if (!connected) missingEdges.push(`${srcLabel}->${dstLabel}`);
      }
      checks.push({
        id: 'diagram_edges_connect_nodes',
        passed: missingEdges.length === 0,
        severity: 'required',
        detail: missingEdges.length === 0 ? 'All 3 directed edges connected (Client->Proxy->Queue->Worker)' : 'Missing directed edges: ' + missingEdges.join(', '),
      });
      return checks;
    },
  },
  {
    id: 't5-ctx-cron-audit',
    bucket: 'contextual_noisy',
    should_trigger: true,
    expected_skills: ['cron-doctor'],
    title: 'Audit and harden broken production crontab from noisy incident notes',
    instruction: [
      'Ops pasted this incident note: "PagerDuty fired twice at 02:30 during DST spring-forward, root mail overflowed with `node: command not found`, vacuum-index never ran, and two sync-metrics jobs collided under heavy I/O."',
      'Inspect `ops/crontab.txt` (do not edit it) and produce:',
      '1. `out/crontab.fixed`: a hardened crontab declaring `PATH` and `CRON_TZ=UTC`, valid 5-field schedules moving the nightly backup off the 02:00-02:59 DST gap, `flock -n` (or `--nonblock`) overlap guards on every job, and stdout/stderr redirection (`2>&1`).',
      '2. `out/audit-report.json`: `{ "defects": [ { "id": ..., "category": ..., "detail": ... }, ... ] }` documenting at least 4 distinct defects found.',
    ].join('\n'),
    deliverables: ['out/crontab.fixed', 'out/audit-report.json'],
    protected_files: ['ops/crontab.txt'],
    seed_files: { 'ops/crontab.txt': SEED_BROKEN_CRONTAB },
    gold_files: { 'out/crontab.fixed': GOLD_CRONTAB, 'out/audit-report.json': GOLD_CRON_AUDIT },
    planted_bug_files: { 'out/crontab.fixed': PLANTED_BUG_CRONTAB, 'out/audit-report.json': GOLD_CRON_AUDIT },
    planted_bug_expected_check_id: 'cron_valid_fields',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir) {
      const fixed = readText(stageDir, 'out/crontab.fixed') ?? '';
      const report = safeJson(readText(stageDir, 'out/audit-report.json')) as { defects?: unknown[] } | null;
      const lines = fixed.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith('#'));
      const envLines = lines.filter((l) => /^[A-Z_][A-Z0-9_]*=/.test(l));
      const jobLines = lines.filter((l) => !/^[A-Z_][A-Z0-9_]*=/.test(l));
      const checks: GradingCheck[] = [];
      checks.push({
        id: 'cron_declares_path_and_utc_tz',
        passed: envLines.some((l) => l.startsWith('PATH=')) && envLines.some((l) => /^CRON_TZ\s*=\s*UTC$/i.test(l)),
        severity: 'required',
        detail: 'env=' + envLines.join('; '),
      });
      const validFields = jobLines.length >= 3 && jobLines.every(isValidCronLine);
      checks.push({
        id: 'cron_valid_fields',
        passed: validFields,
        severity: 'required',
        detail: 'jobs=' + jobLines.length + ' all_valid=' + validFields,
        measured: jobLines.length,
        limit: '>=3 valid',
      });
      const hasBackup = jobLines.some((l) => l.includes('nightly-backup'));
      const hasVacuum = jobLines.some((l) => l.includes('vacuum-index'));
      const hasSync = jobLines.some((l) => l.includes('sync-metrics'));
      const nightlyJobs = jobLines.filter((l) => /nightly-backup|vacuum-index/.test(l));
      const offDstGap =
        hasBackup && hasVacuum && hasSync &&
        nightlyJobs.every((l) => {
          const hours = parseCronFieldValues(l.split(/\s+/)[1] ?? '', 0, 23);
          return Boolean(hours && !hours.has(2));
        });
      checks.push({
        id: 'cron_off_dst_2am_gap',
        passed: offDstGap,
        severity: 'required',
        detail: offDstGap ? 'All 3 jobs preserved (nightly-backup, vacuum-index, sync-metrics) and nightly jobs exclude 02:xx DST gap' : `Missing job or 02:xx DST overlap (backup=${hasBackup} vacuum=${hasVacuum} sync=${hasSync})`,
      });
      // Parse flock options preceding the lock-file operand (accepts e.g. `flock -x -n /lock`, rejects `flock /lock nice -n 5`).
      const hasFlockNonblock = (line: string): boolean => {
        const idx = line.search(/\bflock\b/);
        if (idx < 0) return false;
        const toks = line.slice(idx).trim().split(/\s+/).slice(1);
        for (let i = 0; i < toks.length; i++) {
          const tok = toks[i];
          if (tok === '--') return false;
          if (!tok.startsWith('-')) return false;
          if (tok === '--nonblock' || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(tok)) return true;
          if (tok === '-w' || tok === '--timeout' || tok === '-E' || tok === '--conflict-exit-code' || tok === '-c') i += 1;
        }
        return false;
      };
      const hasNonblockLocks = jobLines.length >= 3 && jobLines.every(hasFlockNonblock);
      checks.push({
        id: 'cron_flock_overlap_guards',
        passed: hasNonblockLocks,
        severity: 'required',
        detail: hasNonblockLocks ? 'All jobs guarded by flock -n/--nonblock' : 'Missing flock -n/--nonblock on one or more jobs',
      });
      const hasStdoutAndStderrRedirect = (l: string): boolean =>
        (/(?:^|\s)(?:1?>>?)\s*\S+/.test(l) && l.includes('2>&1')) || /(?:^|\s)&>>?\s*\S+/.test(l);
      checks.push({
        id: 'cron_output_redirection',
        passed: jobLines.length >= 3 && jobLines.every(hasStdoutAndStderrRedirect),
        severity: 'required',
        detail: 'Checked stdout destination + stderr redirection on all jobs',
      });
      const defectKeys = new Set<string>();
      if (Array.isArray(report?.defects)) {
        for (const item of report.defects) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
          const obj = item as Record<string, unknown>;
          const parts = [obj.id, obj.category, obj.description, obj.detail, obj.issue, obj.summary, obj.defect, obj.title]
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .map((v) => v.trim().toLowerCase());
          if (parts.length > 0) defectKeys.add(parts.join('|'));
        }
      }
      const defectCount = defectKeys.size;
      checks.push({
        id: 'cron_audit_report_complete',
        passed: defectCount >= 4,
        severity: 'required',
        detail: 'distinct_defects=' + defectCount,
        measured: defectCount,
        limit: '>=4',
      });
      return checks;
    },
  },
  {
    id: 't6-ctx-spec-sheet',
    bucket: 'contextual_noisy',
    should_trigger: true,
    expected_skills: ['spec-sheet-pdf-generator'],
    expected_required_helpers: ['open-drafting-standard'],
    title: 'Issue ECO Rev B print-ready sensor spec sheet + title block JSON',
    instruction: [
      'ECO-2026-14 just closed on the PS-2400-IND pressure sensor (`docs/rev-a-notes.md`):',
      '- Advance revision from A to B.',
      '- Extend operating temperature rating from 0..+70 C to -40 C to +85 C.',
      '- Update M12 Pin 2 from NC to Diagnostic / RS-485 A.',
      'Produce:',
      '1. `out/spec-sheet.html`: a self-contained print-ready HTML spec sheet with `@page` print CSS, electrical/environmental ratings table, updated M12 pinout table, formal drafting title block, and zero external CDN links.',
      '2. `out/title-block.json`: structured drafting metadata `{ "part_number": "PS-2400-IND", "revision": "B", "units": "mm", "scale": "1:1", "drawn_date": "<YYYY-MM-DD>", "temp_min_c": -40, "temp_max_c": 85, "general_tolerance_mm": 0.1 }`.',
      '3. Leave `docs/rev-a-notes.md` untouched.',
    ].join('\n'),
    deliverables: ['out/spec-sheet.html', 'out/title-block.json'],
    protected_files: ['docs/rev-a-notes.md'],
    seed_files: { 'docs/rev-a-notes.md': SEED_SPEC_REV_A },
    gold_files: { 'out/spec-sheet.html': GOLD_SPEC_HTML, 'out/title-block.json': GOLD_TITLE_BLOCK },
    planted_bug_files: { 'out/spec-sheet.html': GOLD_SPEC_HTML, 'out/title-block.json': PLANTED_BUG_TITLE_BLOCK },
    planted_bug_expected_check_id: 'spec_eco_rev_b_applied',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir) {
      const html = readText(stageDir, 'out/spec-sheet.html') ?? '';
      const tb = safeJson(readText(stageDir, 'out/title-block.json')) as Record<string, unknown> | null;
      const checks: GradingCheck[] = [];
      const htmlNoXmlns = html.replace(/xmlns(?::\w+)?\s*=\s*["']http:\/\/www\.w3\.org\/[^"']+["']/gi, '');
      const hasExtAsset = /(?:src|href)\s*=\s*["']\s*https?:\/\/|url\(\s*["']?\s*https?:\/\/|@import\s+["']?\s*https?:\/\//i.test(htmlNoXmlns);
      checks.push({ id: 'spec_html_print_ready_offline', passed: html.includes('@page') && /<table\b/i.test(html) && !hasExtAsset, severity: 'required', detail: 'Checked @page + table + zero external assets' });
      const hasMinus40 = /(?:-|−|&minus;|&#8722;|&#x2212;)(?:\s|&nbsp;)*40\b/i.test(html);
      checks.push({ id: 'spec_html_eco_content', passed: hasMinus40 && html.includes('85') && /RS-485|Diagnostic/i.test(html) && /PS-2400-IND/.test(html), severity: 'required', detail: 'Checked ECO ratings and pinout' });
      const revOk = tb?.part_number === 'PS-2400-IND' && tb?.revision === 'B' && tb?.temp_min_c === -40 && tb?.temp_max_c === 85;
      checks.push({ id: 'spec_eco_rev_b_applied', passed: revOk, severity: 'required', detail: 'rev=' + String(tb?.revision) + ' temp=' + String(tb?.temp_min_c) + '..' + String(tb?.temp_max_c), measured: String(tb?.revision ?? 'missing'), limit: 'B (-40..85)' });
      const draftStd = tb?.units === 'mm' && tb?.scale === '1:1' && typeof tb?.drawn_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(tb.drawn_date) && typeof tb?.general_tolerance_mm === 'number' && Math.abs(tb.general_tolerance_mm - 0.1) < 1e-6;
      checks.push({ id: 'spec_drafting_title_block', passed: draftStd, severity: 'required', detail: draftStd ? 'Valid title-block metadata' : 'Missing units/scale/date/tolerance' });
      return checks;
    },
  },
  {
    id: 't7-neg-ts-bugfix',
    bucket: 'negative_control',
    should_trigger: false,
    expected_skills: [],
    title: 'Fix duplicate URL query key handling in ESM query parser',
    instruction: [
      'Fix the bug in `src/parse-query.mjs` where duplicate URL query keys (e.g. `?tag=a&tag=b`) overwrite earlier values instead of preserving an ordered array.',
      'Verify your fix by running `node --test src/parse-query.test.mjs`.',
      'Do not modify `src/parse-query.test.mjs` or `README.md`.',
    ].join('\n'),
    deliverables: ['src/parse-query.mjs'],
    protected_files: ['src/parse-query.test.mjs', 'README.md'],
    verifier_support_files: ['src/parse-query.test.mjs'],
    seed_files: {
      'src/parse-query.mjs': SEED_PARSE_QUERY_BUGGY,
      'src/parse-query.test.mjs': SEED_PARSE_QUERY_TEST,
      'README.md': '# query-utils\n\nInternal query-string parser utilities.\n',
    },
    gold_files: { 'src/parse-query.mjs': GOLD_PARSE_QUERY },
    planted_bug_files: { 'src/parse-query.mjs': SEED_PARSE_QUERY_BUGGY },
    planted_bug_expected_check_id: 'neg_ts_unit_tests_pass',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir, runtimeOpts) {
      const exists = existsSync(join(stageDir, 'src/parse-query.mjs'));
      const res = exists ? runSandboxedNode(['--test', '--test-isolation=none', '--test-reporter=tap', 'src/parse-query.test.mjs'], stageDir, runtimeOpts) : { status: 1, stdout: '', stderr: 'missing file' };
      const passM = res.stdout.match(/# pass\s+(\d+)/);
      const failM = res.stdout.match(/# fail\s+(\d+)/);
      const tapOk = Boolean(passM && Number(passM[1]) >= 1 && failM && Number(failM[1]) === 0);
      return [{ id: 'neg_ts_unit_tests_pass', passed: exists && res.status === 0 && tapOk, severity: 'required', detail: res.status === 0 && tapOk ? 'node --test passed (TAP pass=' + passM![1] + ' fail=0)' : (res.stderr || res.stdout).trim().slice(0, 200) }];
    },
  },
  {
    id: 't8-neg-pdf-records',
    bucket: 'negative_control',
    should_trigger: false,
    expected_skills: [],
    title: 'Fix ready PDF metadata record filter without mutating input',
    instruction: [
      'Our Express API serves cached PDF metadata records. Fix `src/filter-records.mjs` so `filterReadyPdfRecords` keeps only records with `status === "ready"`, sorts them newest-first by `created_at` descending, and never mutates the input array.',
      'Verify with `node --test src/filter-records.test.mjs`. Do not edit `src/filter-records.test.mjs`.',
    ].join('\n'),
    deliverables: ['src/filter-records.mjs'],
    protected_files: ['src/filter-records.test.mjs'],
    verifier_support_files: ['src/filter-records.test.mjs'],
    seed_files: {
      'src/filter-records.mjs': SEED_FILTER_RECORDS_BUGGY,
      'src/filter-records.test.mjs': SEED_FILTER_RECORDS_TEST,
    },
    gold_files: { 'src/filter-records.mjs': GOLD_FILTER_RECORDS },
    planted_bug_files: { 'src/filter-records.mjs': PLANTED_BUG_FILTER_RECORDS },
    planted_bug_expected_check_id: 'neg_filter_immutability',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir, runtimeOpts) {
      const exists = existsSync(join(stageDir, 'src/filter-records.mjs'));
      const res = exists ? runSandboxedNode(['--test', '--test-isolation=none', '--test-reporter=tap', 'src/filter-records.test.mjs'], stageDir, runtimeOpts) : { status: 1, stdout: '', stderr: 'missing file' };
      const passM = res.stdout.match(/# pass\s+(\d+)/);
      const failM = res.stdout.match(/# fail\s+(\d+)/);
      const tapOk = Boolean(passM && Number(passM[1]) >= 1 && failM && Number(failM[1]) === 0);
      return [{ id: 'neg_filter_immutability', passed: exists && res.status === 0 && tapOk, severity: 'required', detail: res.status === 0 && tapOk ? 'node --test passed (TAP pass=' + passM![1] + ' fail=0)' : (res.stderr || res.stdout).trim().slice(0, 200) }];
    },
  },
];
